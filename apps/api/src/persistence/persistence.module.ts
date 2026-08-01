import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  ProcessedMessage,
  ProcessedMessageSchema,
} from './schemas/processed-message.schema';
import {
  ThreadTicketMap,
  ThreadTicketMapSchema,
} from './schemas/thread-ticket-map.schema';
import { OauthToken, OauthTokenSchema } from './schemas/oauth-token.schema';
import {
  ClassificationAudit,
  ClassificationAuditSchema,
} from './schemas/classification-audit.schema';
import { AppSettings, AppSettingsSchema } from './schemas/app-settings.schema';
import {
  SettingsHistory,
  SettingsHistorySchema,
} from './schemas/settings-history.schema';
import { ReplayRun, ReplayRunSchema } from './schemas/replay-run.schema';
import {
  ReplayResult,
  ReplayResultSchema,
} from './schemas/replay-result.schema';
import { ProcessedMessageRepository } from './repositories/processed-message.repository';
import { ThreadTicketMapRepository } from './repositories/thread-ticket-map.repository';
import { OAuthTokenRepository } from './repositories/oauth-token.repository';
import { ClassificationAuditRepository } from './repositories/classification-audit.repository';
import { SettingsRepository } from './repositories/settings.repository';
import { ReplayRunRepository } from './repositories/replay-run.repository';
import { ReplayResultRepository } from './repositories/replay-result.repository';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ProcessedMessage.name, schema: ProcessedMessageSchema },
      { name: ThreadTicketMap.name, schema: ThreadTicketMapSchema },
      { name: OauthToken.name, schema: OauthTokenSchema },
      { name: ClassificationAudit.name, schema: ClassificationAuditSchema },
      { name: AppSettings.name, schema: AppSettingsSchema },
      { name: SettingsHistory.name, schema: SettingsHistorySchema },
      { name: ReplayRun.name, schema: ReplayRunSchema },
      { name: ReplayResult.name, schema: ReplayResultSchema },
    ]),
  ],
  providers: [
    ProcessedMessageRepository,
    ThreadTicketMapRepository,
    OAuthTokenRepository,
    ClassificationAuditRepository,
    SettingsRepository,
    ReplayRunRepository,
    ReplayResultRepository,
  ],
  exports: [
    MongooseModule,
    ProcessedMessageRepository,
    ThreadTicketMapRepository,
    OAuthTokenRepository,
    ClassificationAuditRepository,
    SettingsRepository,
    ReplayRunRepository,
    ReplayResultRepository,
  ],
})
export class PersistenceModule {}
