import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { ClassificationAudit } from '../schemas/classification-audit.schema';

export interface AuditRecord {
  zohoMessageId: string;
  redactedInput: string;
  /**
   * T72 — Το **user message** αυτούσιο, όπως στάλθηκε στο μοντέλο: αποστολέας,
   * λογοκριμένο θέμα, λογοκριμένο σώμα, οριοθέτες με nonce. Κενό όταν δεν έγινε
   * ποτέ κλήση.
   *
   * Το system μέρος **δεν** αποθηκεύεται: χτίζεται αποκλειστικά από ρυθμίσεις,
   * καμία συμβολοσειρά του email δεν φτάνει ποτέ εκεί, και ταυτοποιείται ήδη
   * από τα `promptVersion` + `settingsVersion` της ίδιας εγγραφής.
   */
  sentPrompt: string;
  /** Κενό όταν δεν υπήρξε ποτέ απάντηση (breaker ανοιχτό, timeout, σφάλμα). */
  rawResponse: string;
  /** `null` όταν η απάντηση δεν πέρασε το `ClassificationSchema` ή δεν ήρθε ποτέ. */
  parsedResult: Record<string, unknown> | null;
  /** Κενό όταν δεν έγινε κλήση — δεν υπάρχει μοντέλο να αναφερθεί. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  promptVersion: string;
  /** T30 (D17): το `version` του `SettingsSnapshot` που ίσχυε γι' αυτή την κλήση. */
  settingsVersion: number;
}

/**
 * Append-only. Δεν εκθέτει καμία μέθοδο update/delete πάνω σε υπάρχουσα
 * εγγραφή — μόνο δημιουργία νέας.
 */
@Injectable()
export class ClassificationAuditRepository {
  constructor(
    @InjectModel(ClassificationAudit.name)
    private readonly model: Model<ClassificationAudit>,
  ) {}

  /**
   * `Model<ClassificationAudit>` (χωρίς `& Document`) εδώ επίτηδες: το
   * σχήμα έχει πεδίο `model` (όνομα LLM μοντέλου) που συγκρούεται με τη
   * μέθοδο `Document.prototype.model` — με `ClassificationAuditDocument`
   * το `create()` απορρίπτει το `AuditRecord` ως ασύμβατο τύπο.
   */
  async append(record: AuditRecord): Promise<void> {
    await this.model.create(record);
  }

  /**
   * Η **τελευταία έγκυρη ταξινόμηση** του μηνύματος, ή `null` αν δεν υπάρχει.
   *
   * Υπάρχει για να είναι το retry ντετερμινιστικό: όταν αποτύχει ένα στάδιο
   * *μετά* την ταξινόμηση (π.χ. το `act` με HTTP 422), η επόμενη προσπάθεια
   * ξαναδιαβάζει από εδώ αντί να ξαναρωτήσει το μοντέλο. Χωρίς αυτό, ένα
   * αδύναμο μοντέλο μπορεί να απαντήσει το αντίθετο με την ίδια βεβαιότητα και
   * η δεύτερη προσπάθεια να αρχειοθετήσει σιωπηλά αίτημα πελάτη.
   *
   * Δεν παραβιάζει το append-only: είναι καθαρή ανάγνωση.
   *
   * **Δύο φίλτρα, και τα δύο σκόπιμα:**
   * - `parsedResult: { $ne: null }` — εγγραφές χωρίς ταξινόμηση (breaker
   *   ανοιχτό, timeout, schema-miss) δεν είναι κρίση του μοντέλου· αν
   *   μετρούσαν, μια αποτυχία θα «έσβηνε» έγκυρη προηγούμενη ταξινόμηση.
   * - `promptVersion` — ταξινόμηση που βγήκε με άλλο prompt δεν είναι η ίδια
   *   απόφαση. Αυτή είναι και η **απάντηση στο ερώτημα του ορίου ηλικίας**:
   *   δεν μπαίνει χρονικό όριο. Το email είναι αμετάβλητο, άρα μια ταξινόμηση
   *   του ίδιου κειμένου με το ίδιο prompt είναι εξίσου έγκυρη σήμερα και σε
   *   έναν μήνα· αυτό που την ακυρώνει είναι η αλλαγή του συμβολαίου, όχι το
   *   πέρασμα του χρόνου. Ένα αυθαίρετο κατώφλι θα ήταν είτε πολύ μικρό (και
   *   θα επανέφερε τη μη ντετερμινιστικότητα μέσα στο παράθυρο backoff του
   *   BullMQ) είτε πολύ μεγάλο (και δεν θα έκοβε τίποτα).
   *
   * Το `model` **δεν** μπαίνει στο φίλτρο επίτηδες: το OpenRouter επιστρέφει
   * το όνομα του μοντέλου που τελικά απάντησε, που μπορεί να διαφέρει από το
   * `OPENROUTER_MODEL` (routing, `:free` παραλλαγές). Σύγκριση με το config θα
   * αστοχούσε σχεδόν πάντα και η επαναχρησιμοποίηση δεν θα γινόταν ποτέ.
   */
  /**
   * **Όλες** οι εγγραφές ενός μηνύματος, νεότερη πρώτη — το ιστορικό που
   * δείχνει η λεπτομέρεια του `GET /admin/messages/:id` (T42).
   *
   * Σε αντίθεση με το `findLatestClassification`, **δεν** φιλτράρει τίποτα:
   * οι κλήσεις που δεν έφεραν ποτέ απάντηση (breaker ανοιχτός, timeout,
   * schema-miss) είναι ακριβώς αυτό που ψάχνει όποιος ρωτά «γιατί αυτό το
   * email κατέληξε εκεί;». Καθαρή ανάγνωση, το append-only μένει άθικτο.
   *
   * Το index `{ zohoMessageId: 1, createdAt: -1 }` καλύπτει και φίλτρο και
   * ταξινόμηση.
   */
  async findByZohoMessageId(
    zohoMessageId: string,
  ): Promise<ClassificationAudit[]> {
    return this.model
      .find({ zohoMessageId })
      .sort({ createdAt: -1 })
      .lean<ClassificationAudit[]>()
      .exec();
  }

  async findLatestClassification(
    zohoMessageId: string,
    promptVersion: string,
  ): Promise<Record<string, unknown> | null> {
    const latest = await this.model
      .findOne({ zohoMessageId, promptVersion, parsedResult: { $ne: null } })
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    return latest?.parsedResult ?? null;
  }
}
