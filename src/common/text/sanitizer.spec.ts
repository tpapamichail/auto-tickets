import {
  SUBJECT_MAX_LENGTH,
  SUMMARY_MAX_LENGTH,
  sanitizeMultiline,
  sanitizeSingleLine,
  sanitizeSubject,
  sanitizeSummary,
} from './sanitizer';

describe('sanitizer — subject', () => {
  it('αφαιρεί τα newlines ώστε το subject να μείνει σε μία γραμμή', () => {
    const result = sanitizeSubject('Πρόβλημα\nμε το\r\nhosting');

    expect(result).toBe('Πρόβλημα με το hosting');
    expect(result).not.toMatch(/[\r\n]/);
  });

  it('αφαιρεί control characters που θα έσπαγαν το payload προς το Desk', () => {
    const result = sanitizeSubject('Θέμα\u0000 με\u0007 control\u001b chars');

    expect(result).toBe('Θέμα με control chars');
  });

  it('αφαιρεί HTML tags από το subject', () => {
    expect(sanitizeSubject('<b>Επείγον</b> αίτημα')).toBe('Επείγον αίτημα');
  });

  it('δεν αφήνει εκτελέσιμο tag από <script> με το περιεχόμενό του', () => {
    const result = sanitizeSubject('<script>alert(1)</script>Καλημέρα');

    expect(result).not.toContain('<');
    expect(result).not.toContain('alert(1)');
    expect(result).toContain('Καλημέρα');
  });

  it('εξουδετερώνει σπασμένα/nested tags όπως <scr<script>ipt>', () => {
    const result = sanitizeSubject('<scr<script>ipt>alert(1)</script>Γεια');

    expect(result).not.toMatch(/<[^>]*>/);
    expect(result).not.toContain('<');
    expect(result).not.toContain('>');
    expect(result).toContain('Γεια');
  });

  it('εξουδετερώνει διπλά κωδικοποιημένα tags (&lt;script&gt;)', () => {
    const result = sanitizeSubject('&lt;script&gt;alert(1)&lt;/script&gt;Ok');

    expect(result).not.toContain('<');
    expect(result).not.toContain('script');
    expect(result).toContain('Ok');
  });

  it('κόβει σκληρά στο όριο του schema για το suggestedSubject', () => {
    const result = sanitizeSubject('α'.repeat(SUBJECT_MAX_LENGTH + 50));

    expect(result).toHaveLength(SUBJECT_MAX_LENGTH);
  });

  it('συμπτύσσει τα διαδοχικά κενά σε ένα και κάνει trim', () => {
    expect(sanitizeSubject('   Πολλά    κενά   ')).toBe('Πολλά κενά');
  });

  it('επιστρέφει κενό string όταν το input είναι μόνο markup', () => {
    expect(sanitizeSubject('<div></div>')).toBe('');
  });
});

describe('sanitizer — summary', () => {
  it('κρατά τις αλλαγές γραμμής αλλά αφαιρεί τα HTML tags', () => {
    const result = sanitizeSummary('<p>Πρώτη</p><p>Δεύτερη</p>');

    expect(result).not.toContain('<');
    expect(result).toContain('Πρώτη');
    expect(result).toContain('Δεύτερη');
    expect(result).toContain('\n');
  });

  it('κόβει σκληρά στο όριο του schema για το summary', () => {
    const result = sanitizeSummary('β'.repeat(SUMMARY_MAX_LENGTH + 200));

    expect(result).toHaveLength(SUMMARY_MAX_LENGTH);
  });

  it('αφαιρεί control characters κρατώντας το newline', () => {
    const result = sanitizeSummary('γραμμή\u0000 ένα\nγραμμή δύο');

    expect(result).toBe('γραμμή ένα\nγραμμή δύο');
  });

  it('εξουδετερώνει HTML injection με attributes και event handlers', () => {
    const result = sanitizeSummary(
      '<img src=x onerror="fetch(\'https://evil.example\')">Περίληψη',
    );

    expect(result).not.toContain('onerror');
    expect(result).not.toContain('<');
    expect(result).toContain('Περίληψη');
  });
});

describe('sanitizer — γενικά συμβόλαια', () => {
  it('το sanitizeSingleLine δέχεται ρητό μέγιστο μήκος', () => {
    expect(sanitizeSingleLine('abcdefghij', 4)).toBe('abcd');
  });

  it('το sanitizeMultiline δέχεται ρητό μέγιστο μήκος', () => {
    expect(sanitizeMultiline('abcdefghij', 3)).toBe('abc');
  });

  it('είναι idempotent — δεύτερο πέρασμα δεν αλλάζει το αποτέλεσμα', () => {
    const once = sanitizeSubject('<scr<script>ipt>x</script> &lt;b&gt;bold');

    expect(sanitizeSubject(once)).toBe(once);
  });

  it('αντέχει κενό input χωρίς να πετάξει', () => {
    expect(sanitizeSubject('')).toBe('');
    expect(sanitizeSummary('')).toBe('');
  });
});
