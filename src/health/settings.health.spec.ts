import { HealthIndicatorService } from '@nestjs/terminus';

import { ReadinessService } from '../config/readiness.service';
import type { ReadinessResult } from '../config/readiness.service';
import { SettingsHealthIndicator } from './settings.health';

function indicatorWith(result: ReadinessResult): SettingsHealthIndicator {
  const readiness = {
    check: () => Promise.resolve(result),
  } as unknown as ReadinessService;

  return new SettingsHealthIndicator(new HealthIndicatorService(), readiness);
}

describe('SettingsHealthIndicator', () => {
  it('είναι up όταν κάθε υποχρεωτική ρύθμιση είναι στη θέση της', async () => {
    const indicator = indicatorWith({ ready: true, problems: [] });

    await expect(indicator.isConfigured('settings')).resolves.toEqual({
      settings: { status: 'up' },
    });
  });

  it('είναι down και **απαριθμεί** τι λείπει — αλλιώς το 503 δεν διαγιγνώσκεται', async () => {
    const indicator = indicatorWith({
      ready: false,
      problems: [
        {
          code: 'MISSING_SETTING',
          setting: 'zohoMailAccountId',
          detail: 'δεν έχει οριστεί',
        },
        {
          code: 'MODEL_UNSUPPORTED',
          setting: 'openRouterModel',
          detail: 'δεν υποστηρίζει structured_outputs',
        },
      ],
    });

    const result = await indicator.isConfigured('settings');

    expect(result.settings.status).toBe('down');
    expect(result.settings).toMatchObject({
      problems: [
        expect.objectContaining({ setting: 'zohoMailAccountId' }) as unknown,
        expect.objectContaining({ setting: 'openRouterModel' }) as unknown,
      ],
    });
  });
});
