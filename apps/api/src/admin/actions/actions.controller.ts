import {
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { OperatorActionResponse } from '@auto-tickets/shared';

import { BearerGuard } from '../bearer.guard';
import { ActionsService } from './actions.service';

/**
 * **Οι ενέργειες χειριστή πάνω σε ένα μήνυμα** (D33) — η ρητή εξαίρεση στο
 * read-only του D23.
 *
 * Τρία routes, ένα ανά ενέργεια, όλα `POST` πάνω στο ίδιο `zohoMessageId`.
 * Πίσω από τον ίδιο `BearerGuard` με κάθε άλλο `/admin/*`: το web δεν έχει
 * δικό του authentication (D22) και δεν αποκτά με την ευκαιρία.
 *
 * Ο controller είναι **λεπτός επίτηδες**: καμία απόφαση, καμία ανάγνωση
 * ρυθμίσεων, κανένα Zoho. Ό,τι κρίνεται (σκαλί λειτουργίας, μετάβαση status,
 * μετάφραση της άρνησης σε `409`) ζει στο `ActionsService` — ένα σημείο για
 * τις τρεις ενέργειες, ώστε το approve του T82 και το rerun του T83 να μην
 * μπορούν να ερμηνεύσουν αλλιώς τους ίδιους κανόνες.
 *
 * `200` και όχι `201`: η ενέργεια δεν δημιουργεί πόρο σε αυτό το URL — αλλάζει
 * την κατάσταση του μηνύματος και επιστρέφει το αποτέλεσμα.
 */
@UseGuards(BearerGuard)
@Controller('admin/messages/:zohoMessageId/actions')
export class ActionsController {
  constructor(private readonly actions: ActionsService) {}

  /**
   * Το μήνυμα κλείνει ως `SKIPPED` και τακτοποιείται όπως κάθε skipped.
   * Πλήρως υλοποιημένο από το T81.
   */
  @Post('dismiss')
  @HttpCode(200)
  dismiss(
    @Param('zohoMessageId') zohoMessageId: string,
  ): Promise<OperatorActionResponse> {
    return this.actions.dismiss(zohoMessageId);
  }

  /**
   * Το μήνυμα γίνεται ticket (T82). Το σώμα είναι **προαιρετικό** — χωρίς
   * αυτό εγκρίνεται ό,τι έκρινε το μοντέλο — και φτάνει εδώ ως `unknown`: η
   * επικύρωσή του (zod) ζει στο `ActionsService`, μαζί με κάθε άλλη απόφαση.
   * Ένα DTO με decorators θα ήταν δεύτερο σημείο αλήθειας για το ίδιο σχήμα.
   */
  @Post('approve')
  @HttpCode(200)
  approve(
    @Param('zohoMessageId') zohoMessageId: string,
    @Body() body: unknown,
  ): Promise<OperatorActionResponse> {
    return this.actions.approve(zohoMessageId, body);
  }

  /** T83 — δηλωμένο με `501`, για τον ίδιο λόγο με το approve. */
  @Post('rerun')
  @HttpCode(200)
  rerun(
    @Param('zohoMessageId') zohoMessageId: string,
  ): Promise<OperatorActionResponse> {
    return this.actions.rerun(zohoMessageId);
  }
}
