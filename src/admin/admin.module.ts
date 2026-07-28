import { Module } from '@nestjs/common';

import { PersistenceModule } from '../persistence/persistence.module';
import { AdminController } from './admin.controller';
import { BearerGuard } from './bearer.guard';
import { ShadowReportService } from './shadow-report.service';

@Module({
  imports: [PersistenceModule],
  controllers: [AdminController],
  providers: [ShadowReportService, BearerGuard],
})
export class AdminModule {}
