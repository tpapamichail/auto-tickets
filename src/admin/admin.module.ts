import { Module } from '@nestjs/common';

import { ClassificationModule } from '../classification/classification.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { ZohoModule } from '../zoho/zoho.module';
import { AdminController } from './admin.controller';
import { BearerGuard } from './bearer.guard';
import { DiscoveryController } from './discovery.controller';
import { SettingsController } from './settings.controller';
import { ShadowReportService } from './shadow-report.service';

/**
 * Τα `/admin/*` endpoints: το shadow report (T23) και —από το T31— οι
 * ρυθμίσεις με το discovery τους.
 *
 * Το `ZohoModule` και το `ClassificationModule` μπαίνουν εδώ για τους clients
 * που χρειάζονται το discovery και το validation πριν την αποθήκευση: ένας
 * έλεγχος, τρεις καταναλωτές (boot → readiness → PUT, D18). Ο `SettingsService`
 * και ο `ReadinessService` έρχονται από τα global modules τους.
 *
 * **Όλα δουλεύουν και σε αρύθμιστο σύστημα** (D18): αλλιώς δεν θα υπήρχε
 * τρόπος να διορθωθεί η ρύθμιση που εμποδίζει το σύστημα να δουλέψει.
 */
@Module({
  imports: [PersistenceModule, ZohoModule, ClassificationModule],
  controllers: [AdminController, SettingsController, DiscoveryController],
  providers: [ShadowReportService, BearerGuard],
})
export class AdminModule {}
