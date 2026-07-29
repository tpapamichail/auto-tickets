import { Global, Module } from '@nestjs/common';

import { ClassificationModule } from '../classification/classification.module';
import { MetricsModule } from '../metrics/metrics.module';
import { ZohoModule } from '../zoho/zoho.module';
import { ReadinessService } from './readiness.service';

/**
 * Ο έλεγχος ετοιμότητας του D18, ως ξεχωριστό global module.
 *
 * **Γιατί όχι μέσα στο `SettingsModule`:** ο `ReadinessService` καλεί τους
 * clients (Zoho Mail, OpenRouter), οπότε το module του σέρνει μαζί του Zoho,
 * classification και metrics. Το `SettingsModule` το φορτώνει **κάθε** άλλο
 * module για να διαβάσει ρυθμίσεις· αν κουβαλούσε αυτή την ουρά, ένα test που
 * θέλει μόνο ρυθμίσεις θα χρειαζόταν ολόκληρη την υποδομή.
 *
 * `@Global()` γιατί οι καταναλωτές του είναι διάσπαρτοι και μεταξύ τους
 * άσχετοι: το `/health/ready`, ο poller, ο worker και —στο T31— το
 * `admin/`. Ο service μένει στο `config/`, όπου ανήκει: είναι γνώση για τις
 * ρυθμίσεις, όχι για την υγεία της διεργασίας.
 *
 * Καμία κυκλική εξάρτηση: η κατεύθυνση είναι μονόδρομη — `config/readiness` →
 * clients → `config/settings`. Οι clients δεν ξέρουν τίποτα για το readiness.
 */
@Global()
@Module({
  imports: [ZohoModule, ClassificationModule, MetricsModule],
  providers: [ReadinessService],
  exports: [ReadinessService],
})
export class ReadinessModule {}
