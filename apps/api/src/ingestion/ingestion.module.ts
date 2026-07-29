import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';

import { ConfigModule } from '../config/config.module';
import { MetricsModule } from '../metrics/metrics.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { QueueModule } from '../queue/queue.module';
import { ZohoModule } from '../zoho/zoho.module';
import { ClaimReaperService } from './claim-reaper.service';
import { PollerService } from './poller.service';
import { WatermarkStore } from './watermark.store';

/**
 * Ingestion: ό,τι βάζει δουλειά **μέσα** στο σύστημα.
 *
 * - `PollerService` (T13) — ο κύκλος poll: σάρωση φακέλου, claim, enqueue.
 * - `WatermarkStore` (T12) — watermark + distributed lock στο Redis.
 * - `ClaimReaperService` (T14) — δίχτυ ασφαλείας για `CLAIMED` που δεν
 *   έφτασαν ποτέ στην ουρά (D9).
 *
 * Και τα τρία δηλώνονται εδώ για πρώτη φορά: τα T12/T14 τα άφησαν χωρίς
 * module, περιμένοντας αυτό.
 *
 * **`ScheduleModule.forRoot()` δηλώνεται εδώ** επειδή το ingestion είναι σήμερα
 * το μόνο module με χρονισμένη δουλειά (`@Cron` του reaper, dynamic interval
 * του poller) και το `AppModule` δεν το φορτώνει ακόμη — το wiring της
 * pipeline είναι δουλειά του T22. Αν κάποιο άλλο module αποκτήσει scheduled
 * jobs, το `forRoot()` πρέπει να **μετακομίσει** στο `AppModule` (καλείται μία
 * φορά ανά εφαρμογή) και εδώ να μη μείνει τίποτα.
 *
 * Το `MetricsModule` εισάγεται για το `recordPollCycle` — ο poller είναι ο
 * μόνος καταναλωτής αυτής της μετρικής. Το `QueueModule` δίνει τον **producer**
 * (`TRIAGE_QUEUE`)· ο consumer ζει στο `ProcessingModule` με δικό του
 * connection, γι' αυτό δεν εισάγεται εδώ.
 */
@Module({
  imports: [
    ScheduleModule.forRoot(),
    ConfigModule,
    PersistenceModule,
    QueueModule,
    ZohoModule,
    MetricsModule,
  ],
  providers: [WatermarkStore, PollerService, ClaimReaperService],
  exports: [WatermarkStore, PollerService, ClaimReaperService],
})
export class IngestionModule {}
