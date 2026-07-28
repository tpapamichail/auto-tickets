import { register as globalRegistry } from 'prom-client';

import { MetricsService } from './metrics.service';

/**
 * Επιστρέφει τις γραμμές δειγμάτων (όχι `# HELP` / `# TYPE`) μιας μετρικής.
 */
function samplesOf(exposition: string, metricName: string): string[] {
  return exposition
    .split('\n')
    .filter((line) => line.startsWith(`${metricName}{`) || line === metricName)
    .concat(
      exposition
        .split('\n')
        .filter((line) => line.startsWith(`${metricName} `)),
    );
}

function valueOf(exposition: string, sampleName: string): number | undefined {
  const line = exposition
    .split('\n')
    .find((current) => current.startsWith(`${sampleName} `));
  return line === undefined ? undefined : Number(line.split(' ')[1]);
}

describe('MetricsService', () => {
  let service: MetricsService;

  beforeEach(() => {
    service = new MetricsService();
  });

  it('εκθέτει και τις επτά μετρικές του T24 σε μορφή Prometheus', async () => {
    const exposition = await service.render();

    for (const name of [
      'triage_messages_total',
      'triage_llm_latency_ms',
      'triage_llm_tokens_total',
      'triage_queue_depth',
      'triage_failures_total',
      'triage_circuit_breaker_open',
      'triage_poll_cycle_ms',
    ]) {
      expect(exposition).toContain(`# HELP ${name} `);
      expect(exposition).toContain(`# TYPE ${name} `);
    }
  });

  it('δηλώνει τον σωστό τύπο ανά μετρική', async () => {
    const exposition = await service.render();

    expect(exposition).toContain('# TYPE triage_messages_total counter');
    expect(exposition).toContain('# TYPE triage_llm_latency_ms histogram');
    expect(exposition).toContain('# TYPE triage_llm_tokens_total counter');
    expect(exposition).toContain('# TYPE triage_queue_depth gauge');
    expect(exposition).toContain('# TYPE triage_failures_total counter');
    expect(exposition).toContain('# TYPE triage_circuit_breaker_open gauge');
    expect(exposition).toContain('# TYPE triage_poll_cycle_ms histogram');
  });

  it('δηλώνει content type συμβατό με το Prometheus text format', () => {
    expect(service.contentType).toContain('text/plain');
    expect(service.contentType).toContain('version=0.0.4');
  });

  it('δύο instances δεν συγκρούονται μεταξύ τους ούτε μολύνουν το global registry', async () => {
    const second = new MetricsService();

    // Αν το service έγραφε στο global registry του prom-client, η δεύτερη
    // δήλωση των ίδιων μετρικών θα πετούσε — το test θα κοκκίνιζε εδώ.
    expect(second).toBeDefined();

    service.recordFailure('llm');
    const firstExposition = await service.render();
    const secondExposition = await second.render();
    const globalExposition = await globalRegistry.metrics();

    expect(valueOf(firstExposition, 'triage_failures_total{stage="llm"}')).toBe(
      1,
    );
    // Τα δύο instances είναι πλήρως ανεξάρτητα.
    expect(
      valueOf(secondExposition, 'triage_failures_total{stage="llm"}'),
    ).toBeUndefined();
    expect(globalExposition).not.toContain('triage_failures_total');
  });

  describe('recordMessage', () => {
    it('αυξάνει το triage_messages_total με labels decision, decision_path και shadow_mode', async () => {
      service.recordMessage('CREATE_TICKET', 'LLM', true);
      service.recordMessage('CREATE_TICKET', 'LLM', true);
      service.recordMessage('SKIP', 'RULE', false);

      const exposition = await service.render();

      expect(
        valueOf(
          exposition,
          'triage_messages_total{decision="CREATE_TICKET",decision_path="LLM",shadow_mode="true"}',
        ),
      ).toBe(2);
      expect(
        valueOf(
          exposition,
          'triage_messages_total{decision="SKIP",decision_path="RULE",shadow_mode="false"}',
        ),
      ).toBe(1);
    });

    it('γράφει το shadow_mode ως "true"/"false" και όχι ως 1/0', async () => {
      service.recordMessage('NEEDS_REVIEW', 'FALLBACK', false);

      const exposition = await service.render();
      const [line] = samplesOf(exposition, 'triage_messages_total');

      expect(line).toContain('shadow_mode="false"');
    });
  });

  describe('recordLlm', () => {
    it('καταγράφει τη διάρκεια της κλήσης σε histogram ανά model', async () => {
      service.recordLlm('anthropic/claude-x', 120, 100, 20);
      service.recordLlm('anthropic/claude-x', 3000, 100, 20);

      const exposition = await service.render();

      expect(
        valueOf(
          exposition,
          'triage_llm_latency_ms_count{model="anthropic/claude-x"}',
        ),
      ).toBe(2);
      expect(
        valueOf(
          exposition,
          'triage_llm_latency_ms_sum{model="anthropic/claude-x"}',
        ),
      ).toBe(3120);
    });

    it('χωρίζει τα tokens σε input και output μέσω του label kind', async () => {
      service.recordLlm('openai/gpt-x', 200, 1500, 300);
      service.recordLlm('openai/gpt-x', 200, 500, 100);

      const exposition = await service.render();

      expect(
        valueOf(
          exposition,
          'triage_llm_tokens_total{model="openai/gpt-x",kind="input"}',
        ),
      ).toBe(2000);
      expect(
        valueOf(
          exposition,
          'triage_llm_tokens_total{model="openai/gpt-x",kind="output"}',
        ),
      ).toBe(400);
    });
  });

  describe('setQueueDepth', () => {
    it('αντικαθιστά την τιμή του gauge αντί να την αθροίζει', async () => {
      service.setQueueDepth(7);
      service.setQueueDepth(3);

      const exposition = await service.render();

      expect(valueOf(exposition, 'triage_queue_depth')).toBe(3);
    });
  });

  describe('recordFailure', () => {
    it('μετράει τις αποτυχίες ξεχωριστά ανά stage', async () => {
      service.recordFailure('fetch_content');
      service.recordFailure('llm');
      service.recordFailure('llm');

      const exposition = await service.render();

      expect(
        valueOf(exposition, 'triage_failures_total{stage="fetch_content"}'),
      ).toBe(1);
      expect(valueOf(exposition, 'triage_failures_total{stage="llm"}')).toBe(2);
    });
  });

  describe('setCircuitBreakerOpen', () => {
    it('γράφει 1 όταν το breaker είναι ανοιχτό και 0 όταν κλείνει', async () => {
      service.setCircuitBreakerOpen(true);
      expect(
        valueOf(await service.render(), 'triage_circuit_breaker_open'),
      ).toBe(1);

      service.setCircuitBreakerOpen(false);
      expect(
        valueOf(await service.render(), 'triage_circuit_breaker_open'),
      ).toBe(0);
    });

    it('ξεκινά στο 0 ώστε η μετρική να υπάρχει πριν το πρώτο σφάλμα', async () => {
      expect(
        valueOf(await service.render(), 'triage_circuit_breaker_open'),
      ).toBe(0);
    });
  });

  describe('recordPollCycle', () => {
    it('καταγράφει τη διάρκεια κάθε κύκλου polling', async () => {
      service.recordPollCycle(400);
      service.recordPollCycle(1600);

      const exposition = await service.render();

      expect(valueOf(exposition, 'triage_poll_cycle_ms_count')).toBe(2);
      expect(valueOf(exposition, 'triage_poll_cycle_ms_sum')).toBe(2000);
    });
  });

  /**
   * Οι μετρικές της κατάστασης `UNCONFIGURED` (T29/D18). Χωρίς αυτές, ένα
   * instance που στέκεται σιωπηλά επειδή λείπει ρύθμιση δεν ξεχωρίζει από ένα
   * που δουλεύει κανονικά — ακριβώς το τίμημα που το D18 αναλαμβάνει να
   * καλύψει με alert.
   */
  describe('ρυθμίσεις (T29)', () => {
    it('εκθέτει τις δύο μετρικές κατάστασης ρυθμίσεων με τον σωστό τύπο', async () => {
      const exposition = await service.render();

      expect(exposition).toContain('# TYPE triage_settings_ready gauge');
      expect(exposition).toContain('# TYPE triage_settings_problems counter');
    });

    it('ξεκινά στο 0 — πριν τον πρώτο έλεγχο δεν ξέρουμε ότι είμαστε ρυθμισμένοι', async () => {
      expect(valueOf(await service.render(), 'triage_settings_ready')).toBe(0);
    });

    it('γράφει 1 όταν οι ρυθμίσεις είναι πλήρεις και 0 όταν λείπει κάτι', async () => {
      service.setSettingsReady(true);
      expect(valueOf(await service.render(), 'triage_settings_ready')).toBe(1);

      service.setSettingsReady(false);
      expect(valueOf(await service.render(), 'triage_settings_ready')).toBe(0);
    });

    it('μετράει τα προβλήματα ξεχωριστά ανά code, ώστε το alert να λέει τι φταίει', async () => {
      service.recordSettingsProblem('MISSING_SETTING');
      service.recordSettingsProblem('MISSING_SETTING');
      service.recordSettingsProblem('FOLDER_NOT_FOUND');

      const exposition = await service.render();

      expect(
        valueOf(exposition, 'triage_settings_problems{code="MISSING_SETTING"}'),
      ).toBe(2);
      expect(
        valueOf(
          exposition,
          'triage_settings_problems{code="FOLDER_NOT_FOUND"}',
        ),
      ).toBe(1);
    });
  });
});
