import { Module } from '@nestjs/common';

import { PersistenceModule } from '../../persistence/persistence.module';
import { QueueModule } from '../../queue/queue.module';
import { ZohoModule } from '../../zoho/zoho.module';
import { BearerGuard } from '../bearer.guard';
import { ActionsController } from './actions.controller';
import { ActionsService } from './actions.service';
import { ApproveExecutor } from './approve.executor';
import { DismissExecutor } from './dismiss.executor';
import { RerunExecutor } from './rerun.executor';

/**
 * **Οι ενέργειες χειριστή** (D33, Φάση 16): `POST /admin/messages/:id/actions/*`.
 *
 * Δικό του module και όχι μέρος του `AdminModule`, για έναν λόγο που φαίνεται
 * στο διάγραμμα εξαρτήσεων: εδώ είναι το μόνο σημείο των `/admin/*` που
 * **γράφει** — στη Mongo και στο Zoho. Ο `MessagesController` δίπλα του
 * παραμένει αυστηρά read-only (D23), και η διάκριση χάνεται αν οι δύο μοιραστούν
 * providers.
 *
 * ── Πώς μπαίνουν τα T82/T83 ──────────────────────────────────────
 *
 * Κάθε ενέργεια είναι **ένας executor**: μια `@Injectable()` κλάση με μοναδική
 * δημόσια μέθοδο
 *
 * ```ts
 * execute(zohoMessageId: string, settings: SettingsSnapshot, request?):
 *   Promise<OperatorActionResponse | null>
 * ```
 *
 * όπου το `null` σημαίνει **αποκλειστικά** «η conditional μετάβαση δεν έγινε
 * δεκτή» — ο `ActionsService` το μεταφράζει σε `409`/`404`, ένα σημείο για τις
 * τρεις ενέργειες. Ο executor δεν διαβάζει ποτέ ρυθμίσεις μόνος του (το
 * snapshot έρχεται έτοιμο, D17) και δεν πετά ποτέ HTTP εξαιρέσεις.
 *
 * Το τρίτο όρισμα υπάρχει για τις ενέργειες που δέχονται σώμα — σήμερα μόνο το
 * approve (T82), με τις διορθώσεις του χειριστή. Οι **domain** αστοχίες του
 * (ελλιπές αίτημα, `key` εκτός λίστας, Zoho που δεν απάντησε) ταξιδεύουν ως
 * `ApproveBlockedError` / `ApproveUpstreamError` και γίνονται `422`/`502`
 * **στον service**: το «κανένα HTTP στον executor» δεν σπάει επειδή μια
 * ενέργεια απέκτησε περισσότερους τρόπους να αποτύχει.
 *
 * Το T83 πρόσθεσε τον `RerunExecutor` στους providers εδώ. Κανένα injection
 * token: οι executors είναι concrete κλάσεις — ένα token με προαιρετικό
 * provider θα σήμαινε ότι μια ενέργεια μπορεί να λείπει σιωπηλά στο runtime,
 * ενώ έτσι η απουσία της είναι σφάλμα μεταγλώττισης.
 *
 * Το `ZohoModule` δίνει τους clients (Mail σήμερα, Desk από το T82), το
 * `PersistenceModule` το `processed_messages` και το `QueueModule` το triage
 * queue — το rerun (T83) είναι το μόνο σημείο των `/admin/*` που βάζει job.
 * Ο `SettingsService` έρχεται από το global module του.
 */
@Module({
  imports: [PersistenceModule, ZohoModule, QueueModule],
  controllers: [ActionsController],
  providers: [
    ActionsService,
    DismissExecutor,
    ApproveExecutor,
    RerunExecutor,
    BearerGuard,
  ],
})
export class ActionsModule {}
