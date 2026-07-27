import { Global, Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { AppConfigService } from './app-config.service';
import { validateEnv } from './env.schema';

/**
 * Global config module — δεν χρειάζεται import σε κάθε feature module.
 * Το `@nestjs/config` καλεί το `validateEnv` στο boot· αν σκάσει, το Nest
 * κάνει crash το bootstrap (καμία σιωπηλή πτώση σε default τιμές).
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
