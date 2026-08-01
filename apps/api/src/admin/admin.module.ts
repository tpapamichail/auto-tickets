import { Module } from '@nestjs/common';

import { ClassificationModule } from '../classification/classification.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { ReplayModule } from '../replay/replay.module';
import { ZohoModule } from '../zoho/zoho.module';
import { ActionsModule } from './actions/actions.module';
import { AdminController } from './admin.controller';
import { BearerGuard } from './bearer.guard';
import { DiscoveryController } from './discovery.controller';
import { MessagesController } from './messages.controller';
import { ReplayController } from './replay.controller';
import { SettingsController } from './settings.controller';
import { ShadowReportService } from './shadow-report.service';
import { StatsService } from './stats.service';

/**
 * Τα `/admin/*` endpoints: το shadow report (T23), —από το T31— οι ρυθμίσεις
 * με το discovery τους, και —από το T42— το read-model του UI (λίστα
 * μηνυμάτων, λεπτομέρεια, στατιστικά).
 *
 * Ο `MessagesController` είναι **read-only** και δεν χρειάζεται τίποτα από το
 * `ZohoModule`: ό,τι δείχνει το UI το έχει ήδη γράψει η pipeline στη Mongo.
 *
 * Το `ZohoModule` και το `ClassificationModule` μπαίνουν εδώ για τους clients
 * που χρειάζονται το discovery και το validation πριν την αποθήκευση: ένας
 * έλεγχος, τρεις καταναλωτές (boot → readiness → PUT, D18). Ο `SettingsService`
 * και ο `ReadinessService` έρχονται από τα global modules τους.
 *
 * **Όλα δουλεύουν και σε αρύθμιστο σύστημα** (D18): αλλιώς δεν θα υπήρχε
 * τρόπος να διορθωθεί η ρύθμιση που εμποδίζει το σύστημα να δουλέψει.
 *
 * Οι **ενέργειες** χειριστή (D33) ζουν σε δικό τους `ActionsModule`: είναι το
 * μόνο κομμάτι των `/admin/*` που γράφει, και η διάκριση από το read-model
 * χάνεται αν μοιραστούν providers.
 *
 * Το `ReplayModule` (D34/T87) μπαίνει για **έναν** provider: τον
 * `ReplayService`. Ο `ReplayController` είναι λεπτό στρώμα HTTP από πάνω του —
 * το «ένα πείραμα τη φορά» και το ψαλίδισμα του `limit` μένουν στον service,
 * ώστε να ισχύουν και για όποιον τον καλέσει χωρίς HTTP.
 */
@Module({
  imports: [
    PersistenceModule,
    ZohoModule,
    ClassificationModule,
    ActionsModule,
    ReplayModule,
  ],
  controllers: [
    AdminController,
    SettingsController,
    DiscoveryController,
    MessagesController,
    ReplayController,
  ],
  providers: [ShadowReportService, StatsService, BearerGuard],
})
export class AdminModule {}
