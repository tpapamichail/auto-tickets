import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';

import { BearerGuard } from './bearer.guard';
import { ShadowReport, ShadowReportService } from './shadow-report.service';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const shadowReportQuerySchema = z.object({
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
});

function parseIsoDate(value: string, paramName: 'from' | 'to'): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(
      `Η παράμετρος '${paramName}' δεν είναι έγκυρη ημερομηνία ISO.`,
    );
  }
  return date;
}

/**
 * Παρσάρει και επικυρώνει τα `from`/`to` του query string. Χωρίς τα δύο →
 * default οι τελευταίες 24 ώρες (per T23 acceptance). Άκυρη ημερομηνία ή
 * `from` μετά το `to` → 400 με σαφές μήνυμα.
 */
export function parseShadowReportQuery(query: Record<string, unknown>): {
  from: Date;
  to: Date;
} {
  const parsed = shadowReportQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new BadRequestException(
      "Οι παράμετροι 'from'/'to' πρέπει να είναι strings.",
    );
  }

  const now = new Date();
  const from = parsed.data.from
    ? parseIsoDate(parsed.data.from, 'from')
    : new Date(now.getTime() - ONE_DAY_MS);
  const to = parsed.data.to ? parseIsoDate(parsed.data.to, 'to') : now;

  if (from.getTime() > to.getTime()) {
    throw new BadRequestException(
      "Η παράμετρος 'from' πρέπει να είναι πριν το 'to'.",
    );
  }

  return { from, to };
}

@UseGuards(BearerGuard)
@Controller('admin')
export class AdminController {
  constructor(private readonly shadowReportService: ShadowReportService) {}

  @Get('shadow-report')
  async getShadowReport(
    @Query() query: Record<string, unknown>,
  ): Promise<ShadowReport> {
    const { from, to } = parseShadowReportQuery(query);
    return this.shadowReportService.generate(from, to);
  }
}
