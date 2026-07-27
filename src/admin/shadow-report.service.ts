import { Injectable } from '@nestjs/common';

import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import {
  ClassificationResult,
  DecisionPath,
  ProcessedMessageStatus,
} from '../persistence/schemas/processed-message.schema';

/**
 * Ονόματα αποφάσεων (όχι statuses) — αυτά ζητά το T23 στο `totals`.
 * Αντιστοίχιση με τα statuses του schema (D-σχόλιο στο T23):
 *   TICKETED      → CREATE_TICKET
 *   APPENDED      → APPEND_TO_TICKET
 *   SKIPPED       → SKIP
 *   NEEDS_REVIEW  → NEEDS_REVIEW
 *   FAILED        → FAILED
 *   CLAIMED, CLASSIFIED → OTHER (ενδιάμεσες καταστάσεις, όχι τελική
 *     απόφαση — π.χ. μήνυμα ακόμη σε επεξεργασία ή stale claim). Χωρίς αυτό
 *     το κλειδί τα totals δεν θα αθροίζουν στο πλήθος των εγγραφών όποτε
 *     υπάρχουν τέτοιες εγγραφές στο διάστημα.
 */
export type MappedDecision =
  | 'CREATE_TICKET'
  | 'APPEND_TO_TICKET'
  | 'NEEDS_REVIEW'
  | 'SKIP'
  | 'FAILED'
  | 'OTHER';

export interface ShadowReportTotals {
  CREATE_TICKET: number;
  APPEND_TO_TICKET: number;
  NEEDS_REVIEW: number;
  SKIP: number;
  FAILED: number;
  OTHER: number;
}

export interface ShadowReportByDecisionPath {
  RULE: number;
  THREAD_MATCH: number;
  LLM: number;
  FALLBACK: number;
}

export interface ConfidenceBucket {
  bucket: string;
  count: number;
}

export interface LowestConfidenceEntry {
  zohoMessageId: string;
  subject: string;
  confidence: number;
  decision: MappedDecision;
}

export interface ShadowReport {
  range: { from: string; to: string };
  totals: ShadowReportTotals;
  byDecisionPath: ShadowReportByDecisionPath;
  confidenceDistribution: ConfidenceBucket[];
  lowestConfidence: LowestConfidenceEntry[];
}

const CONFIDENCE_BUCKET_COUNT = 10;
const LOWEST_CONFIDENCE_LIMIT = 20;

function mapStatusToDecision(status: ProcessedMessageStatus): MappedDecision {
  switch (status) {
    case 'TICKETED':
      return 'CREATE_TICKET';
    case 'APPENDED':
      return 'APPEND_TO_TICKET';
    case 'SKIPPED':
      return 'SKIP';
    case 'NEEDS_REVIEW':
      return 'NEEDS_REVIEW';
    case 'FAILED':
      return 'FAILED';
    case 'CLAIMED':
    case 'CLASSIFIED':
      return 'OTHER';
  }
}

/**
 * `decision` είναι `Mixed` (T20 ακόμη δεν έχει ορίσει τύπο) — μηνύματα που
 * δεν πέρασαν από LLM (π.χ. rule SKIP, thread match) δεν έχουν `confidence`
 * καθόλου. Επιστρέφουμε `null` σε αυτή την περίπτωση ώστε ο caller να τα
 * εξαιρέσει ρητά από την κατανομή αντί να πέσουν σιωπηλά στο bucket
 * `0.0-0.1` και να την αλλοιώσουν.
 */
function extractConfidence(
  decision: ClassificationResult | null,
): number | null {
  if (decision === null || typeof decision !== 'object') {
    return null;
  }
  const confidence = (decision as Record<string, unknown>).confidence;
  return typeof confidence === 'number' && Number.isFinite(confidence)
    ? confidence
    : null;
}

/**
 * `confidence === 1.0` πρέπει να πέφτει στο τελευταίο bucket (`0.9-1.0`),
 * όχι σε ένα ανύπαρκτο 11ο bucket — γι' αυτό `Math.min(..., 9)`. Τιμές εκτός
 * `[0,1]` δεν αναμένονται (το zod schema του classification τις εμποδίζει
 * ήδη στην πηγή) αλλά αν εμφανιστούν αγνοούνται αμυντικά.
 */
function confidenceBucketIndex(confidence: number): number | null {
  if (confidence < 0 || confidence > 1) {
    return null;
  }
  return Math.min(Math.floor(confidence * 10), CONFIDENCE_BUCKET_COUNT - 1);
}

function bucketLabel(index: number): string {
  const start = (index / CONFIDENCE_BUCKET_COUNT).toFixed(1);
  const end = ((index + 1) / CONFIDENCE_BUCKET_COUNT).toFixed(1);
  return `${start}-${end}`;
}

function isKnownDecisionPath(
  path: DecisionPath,
): path is keyof ShadowReportByDecisionPath {
  return (
    path === 'RULE' ||
    path === 'THREAD_MATCH' ||
    path === 'LLM' ||
    path === 'FALLBACK'
  );
}

@Injectable()
export class ShadowReportService {
  constructor(private readonly repository: ProcessedMessageRepository) {}

  async generate(from: Date, to: Date): Promise<ShadowReport> {
    const messages = await this.repository.findForReport(from, to);

    const totals: ShadowReportTotals = {
      CREATE_TICKET: 0,
      APPEND_TO_TICKET: 0,
      NEEDS_REVIEW: 0,
      SKIP: 0,
      FAILED: 0,
      OTHER: 0,
    };

    const byDecisionPath: ShadowReportByDecisionPath = {
      RULE: 0,
      THREAD_MATCH: 0,
      LLM: 0,
      FALLBACK: 0,
    };

    const bucketCounts = new Array<number>(CONFIDENCE_BUCKET_COUNT).fill(0);
    const confidenceEntries: LowestConfidenceEntry[] = [];

    for (const message of messages) {
      const mappedDecision = mapStatusToDecision(message.status);
      totals[mappedDecision] += 1;

      if (isKnownDecisionPath(message.decisionPath)) {
        byDecisionPath[message.decisionPath] += 1;
      }

      const confidence = extractConfidence(message.decision);
      if (confidence !== null) {
        const bucketIndex = confidenceBucketIndex(confidence);
        if (bucketIndex !== null) {
          bucketCounts[bucketIndex] += 1;
        }
        confidenceEntries.push({
          zohoMessageId: message.zohoMessageId,
          subject: message.subject,
          confidence,
          decision: mappedDecision,
        });
      }
    }

    confidenceEntries.sort((a, b) => a.confidence - b.confidence);

    return {
      range: { from: from.toISOString(), to: to.toISOString() },
      totals,
      byDecisionPath,
      confidenceDistribution: bucketCounts.map((count, index) => ({
        bucket: bucketLabel(index),
        count,
      })),
      lowestConfidence: confidenceEntries.slice(0, LOWEST_CONFIDENCE_LIMIT),
    };
  }
}
