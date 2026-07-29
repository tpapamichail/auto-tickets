import { Test } from '@nestjs/testing';

import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import {
  ClassificationResult,
  DecisionPath,
  ProcessedMessage,
  ProcessedMessageStatus,
} from '../persistence/schemas/processed-message.schema';
import { ShadowReportService } from './shadow-report.service';

function buildMessage(
  overrides: Partial<ProcessedMessage> = {},
): ProcessedMessage {
  return {
    zohoMessageId: 'msg-1',
    zohoThreadId: 'thread-1',
    folderId: 'folder-1',
    fromAddress: 'someone@example.com',
    subject: 'Θέμα',
    receivedTime: new Date('2026-07-20T10:00:00.000Z'),
    status: 'TICKETED',
    decisionPath: 'RULE',
    decision: null,
    deskTicketId: null,
    attempts: 0,
    lastError: null,
    shadowMode: false,
    ...overrides,
  };
}

function withConfidence(confidence: number): ClassificationResult {
  return {
    isSupportRequest: true,
    confidence,
    reasoning: 'δοκιμαστικό',
    category: 'hosting',
    priority: 'Normal',
    suggestedSubject: 'δοκιμαστικό θέμα',
    summary: 'δοκιμαστική περίληψη',
    containsCredentials: false,
  };
}

describe('ShadowReportService', () => {
  let service: ShadowReportService;
  let findForReport: jest.Mock;

  const from = new Date('2026-07-20T00:00:00.000Z');
  const to = new Date('2026-07-21T00:00:00.000Z');

  beforeEach(async () => {
    findForReport = jest.fn();

    const moduleRef = await Test.createTestingModule({
      providers: [
        ShadowReportService,
        {
          provide: ProcessedMessageRepository,
          useValue: { findForReport },
        },
      ],
    }).compile();

    service = moduleRef.get<ShadowReportService>(ShadowReportService);
  });

  it('επιστρέφει το εύρος ως ISO strings', async () => {
    findForReport.mockResolvedValue([]);

    const report = await service.generate(from, to);

    expect(report.range).toEqual({
      from: from.toISOString(),
      to: to.toISOString(),
    });
    expect(findForReport).toHaveBeenCalledWith(from, to);
  });

  it('αθροίζει τα totals στο πλήθος των εγγραφών του διαστήματος, με CLAIMED/CLASSIFIED στο OTHER', async () => {
    const messages: ProcessedMessage[] = [
      buildMessage({ zohoMessageId: '1', status: 'TICKETED' }),
      buildMessage({ zohoMessageId: '2', status: 'APPENDED' }),
      buildMessage({ zohoMessageId: '3', status: 'NEEDS_REVIEW' }),
      buildMessage({ zohoMessageId: '4', status: 'SKIPPED' }),
      buildMessage({ zohoMessageId: '5', status: 'FAILED' }),
      buildMessage({ zohoMessageId: '6', status: 'CLAIMED' }),
      buildMessage({ zohoMessageId: '7', status: 'CLASSIFIED' }),
    ];
    findForReport.mockResolvedValue(messages);

    const report = await service.generate(from, to);

    expect(report.totals).toEqual({
      CREATE_TICKET: 1,
      APPEND_TO_TICKET: 1,
      NEEDS_REVIEW: 1,
      SKIP: 1,
      FAILED: 1,
      OTHER: 2,
    });
    const totalValues = Object.values(report.totals) as number[];
    const totalCount = totalValues.reduce((sum, value) => sum + value, 0);
    expect(totalCount).toBe(messages.length);
  });

  it('μετράει το byDecisionPath ανά decisionPath, αγνοώντας null', async () => {
    const paths: DecisionPath[] = [
      'RULE',
      'THREAD_MATCH',
      'LLM',
      'FALLBACK',
      null,
    ];
    const messages = paths.map((decisionPath, index) =>
      buildMessage({ zohoMessageId: `${index}`, decisionPath }),
    );
    findForReport.mockResolvedValue(messages);

    const report = await service.generate(from, to);

    expect(report.byDecisionPath).toEqual({
      RULE: 1,
      THREAD_MATCH: 1,
      LLM: 1,
      FALLBACK: 1,
    });
  });

  it('εξαιρεί από την κατανομή confidence μηνύματα χωρίς confidence (π.χ. rule SKIP, thread match)', async () => {
    const messages = [
      buildMessage({ zohoMessageId: '1', decision: null }),
      // Το πεδίο είναι `Mixed` στη Mongo: μια παλιά ή μερική εγγραφή μπορεί
      // να μη σέβεται τον τύπο. Ο report δεν πρέπει να σκάει.
      buildMessage({
        zohoMessageId: '2',
        decision: {} as unknown as ClassificationResult,
      }),
      buildMessage({ zohoMessageId: '3', decision: withConfidence(0.5) }),
    ];
    findForReport.mockResolvedValue(messages);

    const report = await service.generate(from, to);

    const totalBucketCount = report.confidenceDistribution.reduce(
      (sum, bucket) => sum + bucket.count,
      0,
    );
    expect(totalBucketCount).toBe(1);
    expect(report.lowestConfidence).toHaveLength(1);
  });

  it('βάζει confidence 1.0 στο τελευταίο bucket (0.9-1.0), όχι σε 11ο bucket', async () => {
    findForReport.mockResolvedValue([
      buildMessage({ zohoMessageId: '1', decision: withConfidence(1.0) }),
    ]);

    const report = await service.generate(from, to);

    expect(report.confidenceDistribution).toHaveLength(10);
    const lastBucket = report.confidenceDistribution[9];
    expect(lastBucket.bucket).toBe('0.9-1.0');
    expect(lastBucket.count).toBe(1);
    const sumOfCounts = report.confidenceDistribution.reduce(
      (sum, bucket) => sum + bucket.count,
      0,
    );
    expect(sumOfCounts).toBe(1);
  });

  it('βάζει confidence 0.0 στο πρώτο bucket (0.0-0.1)', async () => {
    findForReport.mockResolvedValue([
      buildMessage({ zohoMessageId: '1', decision: withConfidence(0) }),
    ]);

    const report = await service.generate(from, to);

    expect(report.confidenceDistribution[0]).toEqual({
      bucket: '0.0-0.1',
      count: 1,
    });
  });

  it('επιστρέφει το πολύ 20 lowestConfidence εγγραφές, ταξινομημένες αύξουσα', async () => {
    const messages = Array.from({ length: 30 }, (_, index) =>
      buildMessage({
        zohoMessageId: `msg-${index}`,
        subject: `Θέμα ${index}`,
        decision: withConfidence(index / 30),
      }),
    );
    findForReport.mockResolvedValue(messages);

    const report = await service.generate(from, to);

    expect(report.lowestConfidence).toHaveLength(20);
    const confidences = report.lowestConfidence.map(
      (entry) => entry.confidence,
    );
    const sorted = [...confidences].sort((a, b) => a - b);
    expect(confidences).toEqual(sorted);
    expect(confidences[0]).toBeLessThan(confidences[confidences.length - 1]);
  });

  it('περιλαμβάνει zohoMessageId, subject, confidence και decision στα lowestConfidence — όχι περιεχόμενο email', async () => {
    findForReport.mockResolvedValue([
      buildMessage({
        zohoMessageId: 'msg-low',
        subject: 'Χαμηλό confidence',
        status: 'NEEDS_REVIEW',
        decision: withConfidence(0.1),
      }),
    ]);

    const report = await service.generate(from, to);

    expect(report.lowestConfidence[0]).toEqual({
      zohoMessageId: 'msg-low',
      subject: 'Χαμηλό confidence',
      confidence: 0.1,
      decision: 'NEEDS_REVIEW',
    });
  });

  it('χαρτογραφεί κάθε status στο σωστό decision label', async () => {
    const cases: Array<[ProcessedMessageStatus, string]> = [
      ['TICKETED', 'CREATE_TICKET'],
      ['APPENDED', 'APPEND_TO_TICKET'],
      ['SKIPPED', 'SKIP'],
      ['NEEDS_REVIEW', 'NEEDS_REVIEW'],
      ['FAILED', 'FAILED'],
      ['CLAIMED', 'OTHER'],
      ['CLASSIFIED', 'OTHER'],
    ];

    for (const [status, expectedDecision] of cases) {
      findForReport.mockResolvedValue([
        buildMessage({ status, decision: withConfidence(0.5) }),
      ]);

      const report = await service.generate(from, to);

      expect(report.lowestConfidence[0].decision).toBe(expectedDecision);
    }
  });
});
