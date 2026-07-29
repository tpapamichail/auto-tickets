import { Injectable } from '@nestjs/common';
import { Counter, Gauge, Histogram, Registry } from 'prom-client';

/**
 * Buckets (ms) για τη διάρκεια μιας κλήσης LLM. Πυκνά κάτω από το ένα
 * δευτερόλεπτο (εκεί κρίνεται το p50) και αραιά μέχρι το `OPENROUTER_TIMEOUT_MS`
 * (30s default) ώστε το timeout να φαίνεται ως ξεχωριστό bucket.
 */
const LLM_LATENCY_BUCKETS_MS = [
  50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 20_000, 30_000,
];

/**
 * Buckets (ms) για έναν πλήρη κύκλο polling. Το `POLL_INTERVAL_SECONDS`
 * (90s default) είναι το κρίσιμο όριο: κύκλος που το ξεπερνά σημαίνει ότι ο
 * poller δεν προλαβαίνει τον ρυθμό των εισερχομένων.
 */
const POLL_CYCLE_BUCKETS_MS = [
  100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000, 60_000, 90_000, 180_000,
];

/** Είδος token μιας κλήσης LLM — label `kind` του `triage_llm_tokens_total`. */
export type LlmTokenKind = 'input' | 'output';

/**
 * Το μοναδικό σημείο συγγραφής μετρικών Prometheus του συστήματος.
 *
 * **Δικό του `Registry`, όχι το global του `prom-client`.** Το global registry
 * είναι module-level singleton: δύο δηλώσεις της ίδιας μετρικής πετάνε
 * `Error: A metric with the name … has already been registered`. Με ένα
 * instance ανά service, κάθε test (και κάθε μελλοντικό Nest testing module)
 * φτιάχνει καθαρό registry χωρίς `register.clear()` και χωρίς σειριακή
 * εξάρτηση μεταξύ των test files.
 *
 * Καμία μέθοδος δεν δέχεται περιεχόμενο email — μόνο decisions, στάδια,
 * ονόματα μοντέλων και αριθμούς.
 */
@Injectable()
export class MetricsService {
  private readonly registry = new Registry();

  private readonly messagesTotal = new Counter({
    name: 'triage_messages_total',
    help: 'Σύνολο μηνυμάτων που πέρασαν από την pipeline, ανά τελική απόφαση.',
    labelNames: ['decision', 'decision_path', 'shadow_mode'] as const,
    registers: [this.registry],
  });

  private readonly llmLatencyMs = new Histogram({
    name: 'triage_llm_latency_ms',
    help: 'Διάρκεια (ms) μιας κλήσης ταξινόμησης προς το LLM, ανά μοντέλο.',
    labelNames: ['model'] as const,
    buckets: LLM_LATENCY_BUCKETS_MS,
    registers: [this.registry],
  });

  private readonly llmTokensTotal = new Counter({
    name: 'triage_llm_tokens_total',
    help: 'Σύνολο tokens προς/από το LLM, ανά μοντέλο και είδος (input/output).',
    labelNames: ['model', 'kind'] as const,
    registers: [this.registry],
  });

  private readonly queueDepth = new Gauge({
    name: 'triage_queue_depth',
    help: 'Jobs σε αναμονή, ενεργά ή καθυστερημένα στην ουρά triage.',
    registers: [this.registry],
  });

  private readonly failuresTotal = new Counter({
    name: 'triage_failures_total',
    help: 'Σύνολο αποτυχιών ανά στάδιο της pipeline.',
    labelNames: ['stage'] as const,
    registers: [this.registry],
  });

  private readonly circuitBreakerOpen = new Gauge({
    name: 'triage_circuit_breaker_open',
    help: 'ένα (1) όταν το circuit breaker του LLM είναι ανοιχτό, αλλιώς μηδέν (0).',
    registers: [this.registry],
  });

  private readonly pollCycleMs = new Histogram({
    name: 'triage_poll_cycle_ms',
    help: 'Διάρκεια (ms) ενός πλήρους κύκλου polling του Zoho Mail.',
    buckets: POLL_CYCLE_BUCKETS_MS,
    registers: [this.registry],
  });

  private readonly settingsReady = new Gauge({
    name: 'triage_settings_ready',
    help: 'ένα (1) όταν κάθε υποχρεωτική ρύθμιση είναι στη θέση της, αλλιώς μηδέν (0).',
    registers: [this.registry],
  });

  private readonly settingsProblems = new Counter({
    name: 'triage_settings_problems',
    help: 'Σύνολο προβλημάτων ρυθμίσεων που εντόπισε ο έλεγχος readiness, ανά code.',
    labelNames: ['code'] as const,
    registers: [this.registry],
  });

  constructor() {
    // Τα gauges αρχικοποιούνται ρητά: χωρίς αυτό η μετρική λείπει εντελώς από
    // το scrape μέχρι το πρώτο συμβάν, και ένα alert πάνω της δεν μπορεί να
    // ξεχωρίσει το «όλα καλά» από το «δεν υπάρχει».
    this.queueDepth.set(0);
    this.circuitBreakerOpen.set(0);
    // Μηδέν και όχι ένα: πριν τρέξει ο πρώτος έλεγχος readiness δεν **ξέρουμε**
    // ότι είμαστε ρυθμισμένοι, και η αισιόδοξη αρχική τιμή θα έκρυβε ένα
    // instance που δεν έφτασε ποτέ να ελεγχθεί.
    this.settingsReady.set(0);
  }

  /** Ένα μήνυμα ολοκλήρωσε την pipeline με τη δοσμένη απόφαση. */
  recordMessage(
    decision: string,
    decisionPath: string,
    shadowMode: boolean,
  ): void {
    this.messagesTotal.inc({
      decision,
      decision_path: decisionPath,
      // String και όχι 0/1: το `shadow_mode` είναι label, και ένα label με
      // αριθμητική όψη προσκαλεί λάθος συγκρίσεις σε PromQL.
      shadow_mode: shadowMode ? 'true' : 'false',
    });
  }

  /** Μία ολοκληρωμένη κλήση ταξινόμησης στο LLM: διάρκεια και tokens. */
  recordLlm(
    model: string,
    latencyMs: number,
    inputTokens: number,
    outputTokens: number,
  ): void {
    this.llmLatencyMs.observe({ model }, latencyMs);
    this.llmTokensTotal.inc({ model, kind: 'input' }, inputTokens);
    this.llmTokensTotal.inc({ model, kind: 'output' }, outputTokens);
  }

  /** Τρέχον βάθος της ουράς triage (απόλυτη τιμή, όχι αύξηση). */
  setQueueDepth(depth: number): void {
    this.queueDepth.set(depth);
  }

  /** Μία αποτυχία στο δοσμένο στάδιο της pipeline. */
  recordFailure(stage: string): void {
    this.failuresTotal.inc({ stage });
  }

  /** Κατάσταση του circuit breaker του LLM. */
  setCircuitBreakerOpen(open: boolean): void {
    this.circuitBreakerOpen.set(open ? 1 : 0);
  }

  /** Διάρκεια (ms) ενός πλήρους κύκλου polling. */
  recordPollCycle(durationMs: number): void {
    this.pollCycleMs.observe(durationMs);
  }

  /**
   * Κατάσταση των ρυθμίσεων (D18): είναι το instance ρυθμισμένο ή στέκεται σε
   * `UNCONFIGURED`; Ξεχωριστό από το `pollerEnabled`, που είναι **επιλογή** του
   * διαχειριστή και όχι συνέπεια κατάστασης.
   */
  setSettingsReady(ready: boolean): void {
    this.settingsReady.set(ready ? 1 : 0);
  }

  /**
   * Ένα πρόβλημα ρυθμίσεων, όπως το ονόμασε ο έλεγχος readiness
   * (`MISSING_SETTING`, `FOLDER_NOT_FOUND`, …). `string` και όχι ο τύπος του
   * `ReadinessProblem`, ώστε το metrics module να μη μάθει ποτέ το config —
   * ίδια σύμβαση με το `recordFailure(stage)`.
   */
  recordSettingsProblem(code: string): void {
    this.settingsProblems.inc({ code });
  }

  /** Το σώμα της απάντησης του `GET /metrics`. */
  render(): Promise<string> {
    return this.registry.metrics();
  }

  /** Το `Content-Type` που περιμένει ο Prometheus scraper. */
  get contentType(): string {
    return this.registry.contentType;
  }
}
