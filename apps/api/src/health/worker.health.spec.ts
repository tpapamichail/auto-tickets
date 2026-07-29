import { HealthIndicatorService } from '@nestjs/terminus';
import { Worker } from 'bullmq';

import { TriageJobData } from '../queue/queue.constants';
import { TriageProcessor } from '../processing/triage.processor';
import { TriageWorkerHealthIndicator } from './worker.health';

type WorkerResult = Record<string, { status: string; message?: string }>;

function processorReturning(
  worker: Worker<TriageJobData, void> | null,
): TriageProcessor {
  return { getWorker: () => worker } as unknown as TriageProcessor;
}

function workerWith(isRunning: boolean): Worker<TriageJobData, void> {
  return {
    isRunning: () => isRunning,
  } as unknown as Worker<TriageJobData, void>;
}

describe('TriageWorkerHealthIndicator', () => {
  let healthIndicatorService: HealthIndicatorService;

  beforeEach(() => {
    healthIndicatorService = new HealthIndicatorService();
  });

  it('γίνεται up όταν ο BullMQ worker τρέχει', () => {
    const indicator = new TriageWorkerHealthIndicator(
      healthIndicatorService,
      processorReturning(workerWith(true)),
    );

    const result = indicator.isRunning('triage_worker') as WorkerResult;

    expect(result.triage_worker.status).toBe('up');
  });

  it('γίνεται down όταν δεν έχει δημιουργηθεί καθόλου worker', () => {
    const indicator = new TriageWorkerHealthIndicator(
      healthIndicatorService,
      processorReturning(null),
    );

    const result = indicator.isRunning('triage_worker') as WorkerResult;

    expect(result.triage_worker.status).toBe('down');
    expect(result.triage_worker.message).toContain('worker');
  });

  it('γίνεται down όταν ο worker υπάρχει αλλά έχει σταματήσει', () => {
    const indicator = new TriageWorkerHealthIndicator(
      healthIndicatorService,
      processorReturning(workerWith(false)),
    );

    const result = indicator.isRunning('triage_worker') as WorkerResult;

    expect(result.triage_worker.status).toBe('down');
  });
});
