import {
  ATTACHMENT_FILENAME_FALLBACK,
  ATTACHMENT_FILENAME_MAX_LENGTH,
  sanitizeAttachmentFilename,
} from './attachment-filename';

/**
 * Γραμμένα με `fromCharCode` και όχι ως literals: μέσα σε string της πηγής
 * ένα NUL ή ένα CR είναι αόρατα και το πρώτο «καθάρισμα» του editor τα
 * εξαφανίζει μαζί με το νόημα του test.
 */
const NUL = String.fromCharCode(0);
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);

describe('sanitizeAttachmentFilename', () => {
  it('αφήνει ανέπαφο ένα κανονικό όνομα με ελληνικά και κενά', () => {
    expect(sanitizeAttachmentFilename('Τιμολόγιο 2026.pdf')).toBe(
      'Τιμολόγιο 2026.pdf',
    );
  });

  it('κρατά μόνο το τελευταίο τμήμα σε path traversal με /', () => {
    expect(sanitizeAttachmentFilename('../../etc/passwd')).toBe('passwd');
  });

  it('κρατά μόνο το τελευταίο τμήμα σε path traversal με \\ (Windows)', () => {
    expect(sanitizeAttachmentFilename('..\\..\\Windows\\system.ini')).toBe(
      'system.ini',
    );
  });

  it('δεν αφήνει newline να σπάσει τις κεφαλίδες του multipart part', () => {
    const injected = [
      'a',
      'Content-Disposition: form-data; name="isPublic"',
      '',
      'true.txt',
    ].join(CR + LF);

    const clean = sanitizeAttachmentFilename(injected);

    expect(clean).not.toContain(CR);
    expect(clean).not.toContain(LF);
    expect(clean).toBe(
      'a Content-Disposition: form-data; name=isPublic true.txt',
    );
  });

  it('εξουδετερώνει το NUL της κλασικής απόκρυψης επέκτασης', () => {
    expect(sanitizeAttachmentFilename(`report.pdf${NUL}.exe`)).toBe(
      'report.pdf .exe',
    );
  });

  it('αφαιρεί τα εισαγωγικά που οριοθετούν το filename στο Content-Disposition', () => {
    expect(sanitizeAttachmentFilename('a"; name="file2"; x="b.txt')).toBe(
      'a; name=file2; x=b.txt',
    );
  });

  it('πέφτει σε προεπιλεγμένο όνομα όταν δεν μένει τίποτα', () => {
    expect(sanitizeAttachmentFilename('')).toBe(ATTACHMENT_FILENAME_FALLBACK);
    expect(sanitizeAttachmentFilename('   ')).toBe(
      ATTACHMENT_FILENAME_FALLBACK,
    );
    expect(sanitizeAttachmentFilename('/../')).toBe(
      ATTACHMENT_FILENAME_FALLBACK,
    );
  });

  it('πέφτει σε προεπιλεγμένο όνομα στα σκέτα . και ..', () => {
    expect(sanitizeAttachmentFilename('.')).toBe(ATTACHMENT_FILENAME_FALLBACK);
    expect(sanitizeAttachmentFilename('..')).toBe(ATTACHMENT_FILENAME_FALLBACK);
  });

  it('κρατά τα κρυφά αρχεία που ξεκινούν με τελεία', () => {
    expect(sanitizeAttachmentFilename('.htaccess')).toBe('.htaccess');
  });

  it('κόβει τα υπερμεγέθη ονόματα στο όριο', () => {
    const long = `${'α'.repeat(400)}.pdf`;

    const clean = sanitizeAttachmentFilename(long);

    expect(clean).toHaveLength(ATTACHMENT_FILENAME_MAX_LENGTH);
  });
});
