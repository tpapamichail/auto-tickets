import { Global, Module } from '@nestjs/common';

import { PersistenceModule } from '../persistence/persistence.module';
import { SettingsService } from './settings.service';

/**
 * Οι **λειτουργικές** ρυθμίσεις του D17, ως global module.
 *
 * Γιατί ξεχωριστό module από το `ConfigModule` και όχι δίπλα στο
 * `AppConfigService`: ο `SettingsService` χρειάζεται το `SettingsRepository`,
 * άρα σύνδεση Mongo. Το `ConfigModule` όμως πρέπει να στήνεται **χωρίς** αυτήν
 * — το `MongooseModule.forRootAsync` του `AppModule` το κάνει import για να
 * μάθει το `MONGO_URI` (κύκλος), και τα integration tests του Redis/BullMQ το
 * φορτώνουν μόνο του, χωρίς Mongo πουθενά. Ένα module που έσερνε μαζί του τη
 * βάση θα τα έσπαγε όλα αυτά.
 *
 * `@Global()` για τον ίδιο λόγο με το `ConfigModule`: οι ρυθμίσεις
 * διαβάζονται από κάθε γωνιά της εφαρμογής (clients, stages, poller, guards)
 * και ένα import ανά module δεν προσθέτει καμία πληροφορία.
 */
@Global()
@Module({
  imports: [PersistenceModule],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
