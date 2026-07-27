import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import * as crypto from 'crypto';

// `crypto.timingSafeEqual` είναι builtin, μη-configurable property — δεν
// μπορεί να γίνει `jest.spyOn` πάνω του απευθείας (Node πετάει
// "Cannot redefine property"). Το mockάρουμε ολόκληρο το module κρατώντας
// την πραγματική υλοποίηση (`jest.requireActual`) και τυλίγοντάς την σε
// `jest.fn`, ώστε να παρακολουθούμε τις κλήσεις χωρίς να αλλάξουμε
// συμπεριφορά — έτσι ελέγχουμε ότι το guard πραγματικά καλεί
// `timingSafeEqual` αντί για flaky χρονομέτρηση.
jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof crypto>('crypto');
  return {
    ...actual,
    timingSafeEqual: jest.fn(actual.timingSafeEqual),
  };
});

import { AppConfigService } from '../config/app-config.service';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import { AdminController } from './admin.controller';
import { BearerGuard } from './bearer.guard';
import { ShadowReportService } from './shadow-report.service';

const ADMIN_TOKEN = 'super-secret-admin-token-1234';

interface ErrorResponseBody {
  message: string;
}

interface ShadowReportResponseBody {
  range: { from: string; to: string };
  totals: Record<string, number>;
  byDecisionPath: Record<string, number>;
  confidenceDistribution: unknown[];
  lowestConfidence: unknown[];
}

describe('AdminController (HTTP, e2e-style)', () => {
  let app: INestApplication<App>;
  let findForReport: jest.Mock;

  beforeEach(async () => {
    findForReport = jest.fn().mockResolvedValue([]);

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        BearerGuard,
        ShadowReportService,
        {
          provide: AppConfigService,
          useValue: { adminBearerToken: ADMIN_TOKEN },
        },
        {
          provide: ProcessedMessageRepository,
          useValue: { findForReport },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  it('χωρίς Authorization header → 401', async () => {
    await request(app.getHttpServer()).get('/admin/shadow-report').expect(401);
  });

  it('με λάθος token → 401', async () => {
    await request(app.getHttpServer())
      .get('/admin/shadow-report')
      .set('Authorization', 'Bearer wrong-token')
      .expect(401);
  });

  it('με token ίδιου μήκους αλλά λάθος περιεχομένου → 401', async () => {
    const wrongSameLength = 'x'.repeat(ADMIN_TOKEN.length);

    await request(app.getHttpServer())
      .get('/admin/shadow-report')
      .set('Authorization', `Bearer ${wrongSameLength}`)
      .expect(401);
  });

  it('με σωστό token → 200 και το αναμενόμενο σχήμα απάντησης', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/shadow-report')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200);

    const body = response.body as ShadowReportResponseBody;
    expect(typeof body.range.from).toBe('string');
    expect(typeof body.range.to).toBe('string');
    expect(body.totals).toBeInstanceOf(Object);
    expect(body.byDecisionPath).toBeInstanceOf(Object);
    expect(Array.isArray(body.confidenceDistribution)).toBe(true);
    expect(Array.isArray(body.lowestConfidence)).toBe(true);
  });

  it('το guard χρησιμοποιεί crypto.timingSafeEqual για τη σύγκριση του token', async () => {
    const timingSafeEqualMock = crypto.timingSafeEqual as jest.Mock;
    timingSafeEqualMock.mockClear();

    await request(app.getHttpServer())
      .get('/admin/shadow-report')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200);

    expect(timingSafeEqualMock).toHaveBeenCalled();
  });

  it('άκυρο from → 400 με σαφές μήνυμα', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/shadow-report?from=not-a-date')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(400);

    const body = response.body as ErrorResponseBody;
    expect(body.message).toEqual(expect.stringContaining('from'));
  });

  it('άκυρο to → 400 με σαφές μήνυμα', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/shadow-report?to=not-a-date')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(400);

    const body = response.body as ErrorResponseBody;
    expect(body.message).toEqual(expect.stringContaining('to'));
  });

  it('from μετά το to → 400', async () => {
    const response = await request(app.getHttpServer())
      .get(
        '/admin/shadow-report?from=2026-07-21T00:00:00.000Z&to=2026-07-20T00:00:00.000Z',
      )
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(400);

    const body = response.body as ErrorResponseBody;
    expect(body.message).toBeDefined();
  });

  it('χωρίς from/to → default τελευταίες 24 ώρες', async () => {
    const before = Date.now();

    const response = await request(app.getHttpServer())
      .get('/admin/shadow-report')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200);

    const body = response.body as ShadowReportResponseBody;
    const from = new Date(body.range.from).getTime();
    const to = new Date(body.range.to).getTime();
    const rangeMs = to - from;

    expect(rangeMs).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000 - 1000);
    expect(rangeMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000 + 5000);
    expect(to).toBeGreaterThanOrEqual(before);
  });
});
