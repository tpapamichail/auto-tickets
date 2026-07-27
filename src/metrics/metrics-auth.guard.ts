import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

import { BearerGuard } from '../admin/bearer.guard';
import { AppConfigService } from '../config/app-config.service';

/**
 * Ο διακόπτης του `METRICS_REQUIRE_AUTH` γύρω από το `/metrics`.
 *
 * Δεν υλοποιεί δεύτερο έλεγχο bearer token: όταν η προστασία είναι ενεργή,
 * **αναθέτει στον ίδιο `BearerGuard` του T23** (ίδιο `ADMIN_BEARER_TOKEN`,
 * ίδια timing-safe σύγκριση, ίδια μηνύματα). Ένας δεύτερος έλεγχος θα
 * σήμαινε δεύτερο σημείο που μπορεί να αποκλίνει σε ασφάλεια.
 *
 * Ο λόγος που χρειάζεται καθόλου wrapper: τα `@UseGuards()` του Nest είναι
 * στατικά decorators — δεν υπάρχει τρόπος να «μπει» ή «να βγει» ένας guard
 * ανάλογα με env var χωρίς ένα ενδιάμεσο guard που το αποφασίζει σε χρόνο
 * εκτέλεσης.
 */
@Injectable()
export class MetricsAuthGuard implements CanActivate {
  constructor(
    private readonly appConfigService: AppConfigService,
    private readonly bearerGuard: BearerGuard,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.appConfigService.metricsRequireAuth) {
      return true;
    }

    return this.bearerGuard.canActivate(context);
  }
}
