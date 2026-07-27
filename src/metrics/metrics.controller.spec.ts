import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Server } from 'http';
import request from 'supertest';

import { BearerGuard } from '../admin/bearer.guard';
import { AppConfigService } from '../config/app-config.service';
import { TriageQueueMetrics } from '../queue/queue.module';
import { MetricsAuthGuard } from './metrics-auth.guard';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

const VALID_TOKEN = 'a'.repeat(48);

type MetricsConfigStub = Pick<
  AppConfigService,
  'metricsRequireAuth' | 'adminBearerToken'
>;

describe('MetricsController', () => {
  let app: INestApplication;
  const httpServer = (): Server => app.getHttpServer() as Server;
  let configStub: { metricsRequireAuth: boolean; adminBearerToken: string };
  let queueMetrics: { getQueueDepth: jest.Mock };

  beforeEach(async () => {
    configStub = { metricsRequireAuth: false, adminBearerToken: VALID_TOKEN };
    queueMetrics = { getQueueDepth: jest.fn().mockResolvedValue(0) };

    const moduleRef = await Test.createTestingModule({
      controllers: [MetricsController],
      providers: [
        MetricsService,
        MetricsAuthGuard,
        BearerGuard,
        {
          provide: AppConfigService,
          useValue: configStub as MetricsConfigStub,
        },
        { provide: TriageQueueMetrics, useValue: queueMetrics },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  describe('GET /metrics — μορφή απάντησης', () => {
    it('επιστρέφει 200 με σώμα σε έγκυρο Prometheus text format', async () => {
      const response = await request(httpServer()).get('/metrics');

      expect(response.status).toBe(200);
      expect(response.text).toContain('# HELP triage_messages_total ');
      expect(response.text).toContain('# TYPE triage_messages_total counter');
      expect(response.text).toContain('# TYPE triage_queue_depth gauge');
    });

    it('δηλώνει το content type που περιμένει ο Prometheus scraper', async () => {
      const response = await request(httpServer()).get('/metrics');

      expect(response.headers['content-type']).toContain('text/plain');
      expect(response.headers['content-type']).toContain('version=0.0.4');
    });
  });

  describe('GET /metrics — βάθος ουράς', () => {
    it('διαβάζει το τρέχον βάθος της ουράς πριν απαντήσει', async () => {
      queueMetrics.getQueueDepth.mockResolvedValue(42);

      const response = await request(httpServer()).get('/metrics');

      expect(queueMetrics.getQueueDepth).toHaveBeenCalledTimes(1);
      expect(response.text).toContain('triage_queue_depth 42');
    });

    it('εξακολουθεί να απαντά 200 όταν το Redis δεν απαντά', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      queueMetrics.getQueueDepth.mockRejectedValue(new Error('Redis κάτω'));

      const response = await request(httpServer()).get('/metrics');

      expect(response.status).toBe(200);
      expect(response.text).toContain('# TYPE triage_messages_total counter');
    });

    it('δεν γράφει ποτέ το μήνυμα σφάλματος του Redis μέσα στο σώμα του scrape', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      queueMetrics.getQueueDepth.mockRejectedValue(new Error('Redis κάτω'));

      const response = await request(httpServer()).get('/metrics');

      expect(response.text).not.toContain('Redis κάτω');
    });
  });

  describe('GET /metrics — προστασία με METRICS_REQUIRE_AUTH', () => {
    it('με METRICS_REQUIRE_AUTH=false απαντά χωρίς token', async () => {
      configStub.metricsRequireAuth = false;

      const response = await request(httpServer()).get('/metrics');

      expect(response.status).toBe(200);
    });

    it('με METRICS_REQUIRE_AUTH=true και χωρίς token επιστρέφει 401', async () => {
      configStub.metricsRequireAuth = true;

      const response = await request(httpServer()).get('/metrics');

      expect(response.status).toBe(401);
    });

    it('με METRICS_REQUIRE_AUTH=true και λάθος token επιστρέφει 401', async () => {
      configStub.metricsRequireAuth = true;

      const response = await request(httpServer())
        .get('/metrics')
        .set('Authorization', `Bearer ${'b'.repeat(48)}`);

      expect(response.status).toBe(401);
    });

    it('με METRICS_REQUIRE_AUTH=true και σωστό token επιστρέφει 200', async () => {
      configStub.metricsRequireAuth = true;

      const response = await request(httpServer())
        .get('/metrics')
        .set('Authorization', `Bearer ${VALID_TOKEN}`);

      expect(response.status).toBe(200);
      expect(response.text).toContain('# TYPE triage_queue_depth gauge');
    });

    it('δεν διαρρέει το αναμενόμενο token στο σώμα της απόρριψης', async () => {
      configStub.metricsRequireAuth = true;

      const response = await request(httpServer()).get('/metrics');

      expect(JSON.stringify(response.body)).not.toContain(VALID_TOKEN);
    });
  });
});
