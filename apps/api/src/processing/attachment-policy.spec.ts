import type {
  ExtractedPart,
  ExtractionResult,
  SkippedPart,
} from '../common/mime/extract-attachments';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_TOTAL_BYTES,
  applyAttachmentPolicy,
  buildAttachmentNotice,
  buildUploadFailureNotice,
} from './attachment-policy';

/**
 * Πραγματικά bytes, χωρίς μηδενισμό: τα όρια είναι σε megabytes και ένα
 * `new Uint8Array(11MB)` ανά test θα πλήρωνε χρόνο για μνήμη που κανείς δεν
 * διαβάζει.
 */
function bytes(size: number): Uint8Array {
  return Buffer.allocUnsafe(size);
}

const MB = 1024 * 1024;

function part(overrides: Partial<ExtractedPart> = {}): ExtractedPart {
  return {
    filename: 'έγγραφο.pdf',
    contentType: 'application/pdf',
    bytes: bytes(1024),
    disposition: 'attachment',
    ...overrides,
  };
}

function extraction(
  parts: readonly ExtractedPart[],
  skipped: readonly SkippedPart[] = [],
): ExtractionResult {
  return { parts, skipped };
}

describe('applyAttachmentPolicy — τι περνά', () => {
  it('δέχεται και τα inline και τα κανονικά συνημμένα', () => {
    const result = applyAttachmentPolicy(
      extraction([
        part({
          filename: 'logo.png',
          contentType: 'image/png',
          disposition: 'inline',
        }),
        part({ filename: 'τιμολόγιο.pdf' }),
      ]),
    );

    expect(result.accepted.map((a) => a.filename)).toEqual([
      'logo.png',
      'τιμολόγιο.pdf',
    ]);
    expect(result.rejected).toEqual([]);
  });

  it.each([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'application/pdf',
    'text/plain',
    'text/csv',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ])('δέχεται τον τύπο %s', (contentType) => {
    const result = applyAttachmentPolicy(extraction([part({ contentType })]));

    expect(result.accepted).toHaveLength(1);
  });

  it('αναγνωρίζει τον τύπο ανεξάρτητα από πεζά/κεφαλαία και κενά', () => {
    const result = applyAttachmentPolicy(
      extraction([part({ contentType: '  Application/PDF ' })]),
    );

    expect(result.accepted).toHaveLength(1);
  });

  it('καθαρίζει το untrusted filename πριν το δώσει σε οποιονδήποτε', () => {
    const result = applyAttachmentPolicy(
      extraction([part({ filename: '../../etc/passwd' })]),
    );

    expect(result.accepted[0].filename).toBe('passwd');
  });
});

describe('applyAttachmentPolicy — τι κόβεται', () => {
  it('απορρίπτει αρχείο πάνω από το όριο ανά αρχείο, κρατώντας το μέγεθός του', () => {
    const result = applyAttachmentPolicy(
      extraction([
        part({
          filename: 'video.mp4',
          contentType: 'application/pdf',
          bytes: bytes(ATTACHMENT_MAX_FILE_BYTES + 1),
        }),
      ]),
    );

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual([
      {
        filename: 'video.mp4',
        reason: 'TOO_LARGE',
        sizeBytes: ATTACHMENT_MAX_FILE_BYTES + 1,
      },
    ]);
  });

  it('δέχεται αρχείο ακριβώς στο όριο ανά αρχείο', () => {
    const result = applyAttachmentPolicy(
      extraction([part({ bytes: bytes(ATTACHMENT_MAX_FILE_BYTES) })]),
    );

    expect(result.accepted).toHaveLength(1);
  });

  it.each(['application/zip', 'application/x-msdownload', 'video/mp4'])(
    'απορρίπτει τον τύπο %s ως εκτός λίστας',
    (contentType) => {
      const result = applyAttachmentPolicy(
        extraction([part({ filename: 'contract.zip', contentType })]),
      );

      expect(result.accepted).toEqual([]);
      expect(result.rejected).toEqual([
        {
          filename: 'contract.zip',
          reason: 'TYPE_NOT_ALLOWED',
          contentType,
        },
      ]);
    },
  );

  it('κρατά τα πρώτα αρχεία μέχρι το όριο πλήθους και αναφέρει τα υπόλοιπα', () => {
    const parts = Array.from({ length: ATTACHMENT_MAX_COUNT + 2 }, (_, i) =>
      part({ filename: `αρχείο-${i}.pdf`, bytes: bytes(1024) }),
    );

    const result = applyAttachmentPolicy(extraction(parts));

    expect(result.accepted).toHaveLength(ATTACHMENT_MAX_COUNT);
    expect(result.rejected).toEqual([
      { filename: `αρχείο-${ATTACHMENT_MAX_COUNT}.pdf`, reason: 'TOO_MANY' },
      {
        filename: `αρχείο-${ATTACHMENT_MAX_COUNT + 1}.pdf`,
        reason: 'TOO_MANY',
      },
    ]);
  });

  it('σταματά στο συνολικό όριο ανά ticket και αναφέρει ό,τι δεν χώρεσε', () => {
    const nine = 9 * MB;
    const parts = [
      part({ filename: 'α.pdf', bytes: bytes(nine) }),
      part({ filename: 'β.pdf', bytes: bytes(nine) }),
      part({ filename: 'γ.pdf', bytes: bytes(nine) }),
    ];

    const result = applyAttachmentPolicy(extraction(parts));

    expect(result.accepted.map((a) => a.filename)).toEqual(['α.pdf', 'β.pdf']);
    expect(result.rejected).toEqual([
      { filename: 'γ.pdf', reason: 'TOTAL_TOO_LARGE', sizeBytes: nine },
    ]);
    expect(ATTACHMENT_MAX_TOTAL_BYTES).toBeLessThan(3 * nine);
  });

  /**
   * Ένα part που δεν αποκωδικοποιήθηκε είναι ακριβώς η περίπτωση που ο κανόνας
   * «ποτέ σιωπηλή απόρριψη» υπάρχει για να πιάσει: κανείς δεν το είδε ποτέ.
   */
  it('μεταφέρει τα μη αποκωδικοποιήσιμα parts του extractor στα απορριφθέντα', () => {
    const result = applyAttachmentPolicy(
      extraction(
        [],
        [
          {
            reason: 'unknown-encoding',
            contentType: 'application/pdf',
            filename: 'σπασμένο.pdf',
            transferEncoding: 'x-uuencode',
          },
        ],
      ),
    );

    expect(result.rejected).toEqual([
      { filename: 'σπασμένο.pdf', reason: 'UNDECODABLE' },
    ]);
  });

  it('δίνει όνομα και στα ανώνυμα μη αποκωδικοποιήσιμα parts', () => {
    const result = applyAttachmentPolicy(
      extraction(
        [],
        [{ reason: 'unparsable-part', contentType: 'multipart/x' }],
      ),
    );

    expect(result.rejected[0].filename).not.toBe('');
    expect(result.rejected[0].reason).toBe('UNDECODABLE');
  });
});

describe('buildAttachmentNotice — ποτέ σιωπή, ποτέ περιττή ενότητα', () => {
  it('δεν γράφει τίποτα όταν το μήνυμα δεν είχε κανένα αρχείο', () => {
    expect(
      buildAttachmentNotice({ attaching: 0, rejected: [], fetchFailed: false }),
    ).toBe('');
  });

  it('αναφέρει πόσα αρχεία επισυνάπτονται', () => {
    expect(
      buildAttachmentNotice({ attaching: 2, rejected: [], fetchFailed: false }),
    ).toBe('Συνημμένα: 2 αρχεία επισυνάπτονται στο ticket.');
  });

  it('μιλά σε ενικό για ένα αρχείο', () => {
    expect(
      buildAttachmentNotice({ attaching: 1, rejected: [], fetchFailed: false }),
    ).toBe('Συνημμένα: 1 αρχείο επισυνάπτεται στο ticket.');
  });

  it('ονομάζει κάθε αρχείο που δεν μεταφέρθηκε και τον λόγο του', () => {
    const notice = buildAttachmentNotice({
      attaching: 2,
      rejected: [
        {
          filename: 'video.mp4',
          reason: 'TOO_LARGE',
          sizeBytes: 45 * MB,
        },
        {
          filename: 'contract.zip',
          reason: 'TYPE_NOT_ALLOWED',
          contentType: 'application/zip',
        },
      ],
      fetchFailed: false,
    });

    expect(notice).toBe(
      'Συνημμένα: 2 αρχεία επισυνάπτονται στο ticket.\n' +
        'Δεν μεταφέρθηκαν: video.mp4 (45 MB — πάνω από το όριο των 10 MB), ' +
        'contract.zip (τύπος αρχείου εκτός λίστας: application/zip).',
    );
  });

  it('εξηγεί και τα όρια πλήθους, συνόλου και αποκωδικοποίησης', () => {
    const notice = buildAttachmentNotice({
      attaching: 10,
      rejected: [
        { filename: 'ένδεκα.pdf', reason: 'TOO_MANY' },
        {
          filename: 'μεγάλο.pdf',
          reason: 'TOTAL_TOO_LARGE',
          sizeBytes: 9 * MB,
        },
        { filename: 'σπασμένο.pdf', reason: 'UNDECODABLE' },
      ],
      fetchFailed: false,
    });

    expect(notice).toContain('ένδεκα.pdf (πάνω από το όριο των 10 αρχείων');
    expect(notice).toContain(
      'μεγάλο.pdf (9 MB — το σύνολο ξεπερνά το όριο των 25 MB',
    );
    expect(notice).toContain('σπασμένο.pdf (δεν αποκωδικοποιήθηκε');
  });

  it('λέει ρητά ότι το πρωτότυπο μήνυμα δεν ανακτήθηκε', () => {
    const notice = buildAttachmentNotice({
      attaching: 0,
      rejected: [],
      fetchFailed: true,
    });

    expect(notice).toContain('δεν ανακτήθηκε');
    expect(notice).toContain('Zoho Mail');
  });
});

describe('buildUploadFailureNotice', () => {
  it('δεν γράφει τίποτα όταν δεν απέτυχε κανένα ανέβασμα', () => {
    expect(buildUploadFailureNotice([])).toBe('');
  });

  it('ονομάζει τα αρχεία που τελικά δεν ανέβηκαν', () => {
    const notice = buildUploadFailureNotice(['photo.png', 'τιμολόγιο.pdf']);

    expect(notice).toContain('photo.png');
    expect(notice).toContain('τιμολόγιο.pdf');
    expect(notice).toContain('δεν ανέβηκαν');
  });
});
