# T15 — Worker skeleton (no-op)

    Status: done
    Phase: 3
    depends_on: T11
    blocks: T22

## Στόχος

BullMQ worker που καταναλώνει jobs και **δεν κάνει τίποτα** ακόμη. Αποδεικνύει
ότι η ουρά δουλεύει end-to-end πριν μπει η pipeline.

## Αρχεία

- `src/processing/triage.processor.ts`
- `src/processing/pipeline.types.ts`
- `src/processing/processing.module.ts`
- `src/processing/triage.processor.spec.ts`

## Τι να κάνεις

1. Worker στο queue `triage` με `concurrency: QUEUE_CONCURRENCY`.
2. Handler: log `info` με `zohoMessageId` ως correlation id, τίποτα άλλο.
3. Ορισμός των τύπων της pipeline στο `pipeline.types.ts` — αυτοί είναι το
   συμβόλαιο που θα καταναλώσουν τα T16/T20/T21/T22:
   ```ts
   type PipelineContext = {
     zohoMessageId: string;
     summary: MailMessageSummary;
     rawHeaders?: Record<string, string>;
     bodyText?: string;         // πλήρες, πάει στο Desk
     redactedText?: string;     // πάει στο LLM
     redactionHits?: RedactionHit[];
     decision?: Decision;
     decisionPath?: DecisionPath;
   };

   type Decision =
     | { kind: 'CREATE_TICKET'; classification: ClassificationResult }
     | { kind: 'APPEND_TO_TICKET'; deskTicketId: string }
     | { kind: 'NEEDS_REVIEW'; reason: string }
     | { kind: 'SKIP'; reason: string };
   ```
4. Error handling: μη καταπιείς σφάλματα — άφησε το BullMQ να κάνει retry
   σύμφωνα με τη ρύθμιση του T11.

## Acceptance

- Test: job που ενθέτεται καταναλώνεται και ο handler καλείται μία φορά.
- Test: κάθε log line περιέχει `zohoMessageId`.
- Test: exception στον handler → το job σημειώνεται failed, όχι completed.
- `pnpm build` καθαρό με τους νέους τύπους.

## Μην κάνεις

- Μην υλοποιήσεις κανένα stage — μόνο τους τύπους και τον σκελετό.
- Μην αγγίξεις Zoho ή LLM.
