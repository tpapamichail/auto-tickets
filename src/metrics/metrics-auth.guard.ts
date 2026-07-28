import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

import { BearerGuard } from '../admin/bearer.guard';
import { SettingsService } from '../config/settings.service';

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
 * ανάλογα με ρύθμιση χωρίς ένα ενδιάμεσο guard που το αποφασίζει σε χρόνο
 * εκτέλεσης.
 *
 * Η ρύθμιση διαβάζεται **ανά αίτημα** από τον `SettingsService` (D17): ζει
 * πλέον στη βάση και μπορεί να αλλάξει χωρίς restart. Το cache των 30''
 * κάνει το κόστος αμελητέο ακόμη και με scraper κάθε δευτερόλεπτο.
 */
@Injectable()
export class MetricsAuthGuard implements CanActivate {
  constructor(
    private readonly settings: SettingsService,
    private readonly bearerGuard: BearerGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const settings = await this.settings.snapshot();

    if (!settings.metricsRequireAuth) {
      return true;
    }

    return this.bearerGuard.canActivate(context);
  }
}
