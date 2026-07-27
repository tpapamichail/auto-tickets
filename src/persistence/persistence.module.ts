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
import { ProcessedMessageRepository } from './repositories/processed-message.repository';
import { ThreadTicketMapRepository } from './repositories/thread-ticket-map.repository';
import { OAuthTokenRepository } from './repositories/oauth-token.repository';
import { ClassificationAuditRepository } from './repositories/classification-audit.repository';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ProcessedMessage.name, schema: ProcessedMessageSchema },
      { name: ThreadTicketMap.name, schema: ThreadTicketMapSchema },
      { name: OauthToken.name, schema: OauthTokenSchema },
      { name: ClassificationAudit.name, schema: ClassificationAuditSchema },
    ]),
  ],
  providers: [
    ProcessedMessageRepository,
    ThreadTicketMapRepository,
    OAuthTokenRepository,
    ClassificationAuditRepository,
  ],
  exports: [
    MongooseModule,
    ProcessedMessageRepository,
    ThreadTicketMapRepository,
    OAuthTokenRepository,
    ClassificationAuditRepository,
  ],
})
export class PersistenceModule {}
