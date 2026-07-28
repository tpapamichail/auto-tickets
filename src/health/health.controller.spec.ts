import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Server } from 'http';
import {
  HealthIndicatorService,
  MongooseHealthIndicator,
  TerminusModule,
} from '@nestjs/terminus';
import request from 'supertest';

import { HealthController } from './health.controller';
import { RedisHealthIndicator } from './redis.health';
import { SettingsHealthIndicator } from './settings.health';
import { TriageWorkerHealthIndicator } from './worker.health';

const session = new HealthIndicatorService();

const up = (key: string) => session.check(key).up();
const down = (key: string, message: string) => session.check(key).down(message);

/** Το σχήμα της απάντησης του Terminus, όσο χρειάζεται εδώ. */
interface HealthBody {
  status: string;
  details: Record<string, { status: string; message?: string }>;
  error?: Record<string, { status: string; message?: string }>;
}

const bodyOf = (response: { body: unknown }): HealthBody =>
  response.body as HealthBody;

describe('HealthController', () => {
  let app: INestApplication;
  const httpServer = (): Server => app.getHttpServer() as Server;
  let mongoose: { pingCheck: jest.Mock };
  let redis: { pingCheck: jest.Mock };
  let worker: { isRunning: jest.Mock };
  let settings: { isConfigured: jest.Mock };

  beforeEach(async () => {
    mongoose = { pingCheck: jest.fn().mockResolvedValue(up('mongodb')) };
    redis = { pingCheck: jest.fn().mockResolvedValue(up('redis')) };
    worker = { isRunning: jest.fn().mockReturnValue(up('triage_worker')) };
    settings = { isConfigured: jest.fn().mockResolvedValue(up('settings')) };

    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule],
      controllers: [HealthController],
      providers: [
        { provide: MongooseHealthIndicator, useValue: mongoose },
        { provide: RedisHealthIndicator, useValue: redis },
        { provide: TriageWorkerHealthIndicator, useValue: worker },
        { provide: SettingsHealthIndicator, useValue: settings },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /health', () => {
    it('επιστρέφει 200 όταν Mongo και Redis απαντούν', async () => {
      const response = await request(httpServer()).get('/health');

      expect(response.status).toBe(200);
      expect(bodyOf(response).status).toBe('ok');
      expect(bodyOf(response).details.mongodb.status).toBe('up');
      expect(bodyOf(response).details.redis.status).toBe('up');
    });

    it('δεν ελέγχει τον worker — αυτό είναι δουλειά του /health/ready', async () => {
      await request(httpServer()).get('/health');

      expect(worker.isRunning).not.toHaveBeenCalled();
    });

    /**
     * D18: ένα αρύθμιστο instance είναι **ζωντανό**. Αν το liveness κοίταζε τις
     * ρυθμίσεις, ο orchestrator θα το ανακύκλωνε σε βρόχο και δεν θα υπήρχε
     * ποτέ διεργασία για να δεχτεί τη διόρθωση.
     */
    it('δεν κοιτά καθόλου τις ρυθμίσεις — αρύθμιστο δεν σημαίνει νεκρό', async () => {
      const response = await request(httpServer()).get('/health');

      expect(settings.isConfigured).not.toHaveBeenCalled();
      expect(response.status).toBe(200);
    });

    it('με πεσμένη Mongo επιστρέφει 503 και ονομάζει το component που έπεσε', async () => {
      mongoose.pingCheck.mockResolvedValue(
        down('mongodb', 'connection timed out'),
      );

      const response = await request(httpServer()).get('/health');

      expect(response.status).toBe(503);
      expect(bodyOf(response).status).toBe('error');
      expect(Object.keys(bodyOf(response).error ?? {})).toEqual(['mongodb']);
      expect(bodyOf(response).error?.['mongodb'].status).toBe('down');
      expect(bodyOf(response).error?.['mongodb'].message).toContain(
        'connection timed out',
      );
    });

    it('με πεσμένο Redis επιστρέφει 503 και ονομάζει το redis', async () => {
      redis.pingCheck.mockResolvedValue(down('redis', 'ECONNREFUSED'));

      const response = await request(httpServer()).get('/health');

      expect(response.status).toBe(503);
      expect(bodyOf(response).error?.['redis'].status).toBe('down');
    });
  });

  describe('GET /health/ready', () => {
    it('επιστρέφει 200 όταν Mongo, Redis και ο worker είναι ζωντανά', async () => {
      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(200);
      expect(bodyOf(response).details.mongodb.status).toBe('up');
      expect(bodyOf(response).details.redis.status).toBe('up');
      expect(bodyOf(response).details.triage_worker.status).toBe('up');
    });

    it('επιστρέφει 503 και ονομάζει τον worker όταν αυτός δεν τρέχει', async () => {
      worker.isRunning.mockReturnValue(
        down('triage_worker', 'ο BullMQ worker του triage δεν τρέχει'),
      );

      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(503);
      expect(bodyOf(response).error?.['triage_worker'].status).toBe('down');
      expect(bodyOf(response).error?.['triage_worker'].message).toContain(
        'worker',
      );
    });

    it('ελέγχει και τα τέσσερα components, όχι μόνο τον worker', async () => {
      await request(httpServer()).get('/health/ready');

      expect(mongoose.pingCheck).toHaveBeenCalled();
      expect(redis.pingCheck).toHaveBeenCalled();
      expect(worker.isRunning).toHaveBeenCalled();
      expect(settings.isConfigured).toHaveBeenCalled();
    });

    it('απαντά 503 με τη λίστα των ελλείψεων όταν το σύστημα είναι αρύθμιστο', async () => {
      settings.isConfigured.mockResolvedValue(
        session.check('settings').down({
          problems: [
            {
              code: 'MISSING_SETTING',
              setting: 'zohoMailAccountId',
              detail: 'δεν έχει οριστεί',
            },
          ],
        }),
      );

      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(503);
      expect(bodyOf(response).error?.['settings'].status).toBe('down');
      expect(JSON.stringify(bodyOf(response).error)).toContain(
        'zohoMailAccountId',
      );
    });
  });
});
