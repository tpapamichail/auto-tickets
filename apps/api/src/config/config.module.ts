import { Global, Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { AppConfigService } from './app-config.service';
import { validateEnv } from './env.schema';

/**
 * Global config module — δεν χρειάζεται import σε κάθε feature module.
 * Το `@nestjs/config` καλεί το `validateEnv` στο boot· αν σκάσει, το Nest
 * κάνει crash το bootstrap (καμία σιωπηλή πτώση σε default τιμές).
 *
 * **Μόνο bootstrap** (D17): υποδομή, secrets, region, transport. Οι
 * λειτουργικές ρυθμίσεις ζουν στον `SettingsService` του `SettingsModule` —
 * ξεχωριστό module επειδή αυτό εδώ πρέπει να στήνεται **χωρίς Mongo** (το
 * `MongooseModule.forRootAsync` του `AppModule` το χρειάζεται για να μάθει το
 * `MONGO_URI`, και integration tests του Redis το φορτώνουν μόνο του).
 */
@Global()
@Module({
  imports: [
    NestConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
  ],
  providers: [AppConfigService],
  exports: [AppConfigService],
})
export class ConfigModule {}
