import {
  isValidAfm,
  isValidAmka,
  isValidIban,
  isValidGreekIdCard,
  isGreekMobile,
} from './greek-ids';

describe('isValidAfm', () => {
  it('επιστρέφει true για ΑΦΜ με σωστό checksum', () => {
    expect(isValidAfm('123456783')).toBe(true);
    expect(isValidAfm('094259216')).toBe(true);
  });

  it('επιστρέφει false για 9ψήφιο αριθμό τιμολογίου που αποτυγχάνει στο checksum', () => {
    expect(isValidAfm('123456789')).toBe(false);
  });

  it('απορρίπτει ρητά το 000000000 παρότι περνά τα μαθηματικά', () => {
    expect(isValidAfm('000000000')).toBe(false);
  });

  it('επιστρέφει false όταν δεν έχει ακριβώς 9 ψηφία', () => {
    expect(isValidAfm('12345678')).toBe(false);
    expect(isValidAfm('1234567890')).toBe(false);
  });

  it('επιστρέφει false για μη αριθμητικό input χωρίς να πετάει', () => {
    expect(() => isValidAfm('abcdefghi')).not.toThrow();
    expect(isValidAfm('abcdefghi')).toBe(false);
  });

  it('επιστρέφει false για κενό string, whitespace ή undefined-like input', () => {
    expect(isValidAfm('')).toBe(false);
    expect(isValidAfm('   ')).toBe(false);
    expect(isValidAfm('undefined')).toBe(false);
  });
});

describe('isValidAmka', () => {
  it('επιστρέφει true για ΑΜΚΑ με έγκυρη ημερομηνία (01/01) και σωστό Luhn', () => {
    expect(isValidAmka('01019000007')).toBe(true);
  });

  it('δέχεται πάντα το 29/02 ως έγκυρη ημερομηνία, χωρίς να ξέρει τον αιώνα', () => {
    expect(isValidAmka('29020000005')).toBe(true);
  });

  it('επιστρέφει false όταν το checksum Luhn είναι σωστό αλλά η ημερομηνία αρχίζει με μήνα 13 (πχ 31/13)', () => {
    expect(isValidAmka('31130000008')).toBe(false);
  });

  it('επιστρέφει false όταν το checksum Luhn είναι σωστό αλλά η ημερομηνία είναι εντελώς άκυρη (99/99)', () => {
    expect(isValidAmka('99990000004')).toBe(false);
  });

  it('επιστρέφει false για 31/04 — ο Απρίλιος δεν έχει 31 μέρες', () => {
    expect(isValidAmka('31040000007')).toBe(false);
  });

  it('επιστρέφει false όταν η ημερομηνία είναι έγκυρη αλλά το Luhn αποτυγχάνει', () => {
    expect(isValidAmka('01019000008')).toBe(false);
  });

  it('επιστρέφει false όταν δεν έχει ακριβώς 11 ψηφία', () => {
    expect(isValidAmka('0101900000')).toBe(false);
    expect(isValidAmka('010190000071')).toBe(false);
  });

  it('επιστρέφει false για κενό string ή γράμματα χωρίς να πετάει', () => {
    expect(() => isValidAmka('')).not.toThrow();
    expect(isValidAmka('')).toBe(false);
    expect(isValidAmka('abcdefghijk')).toBe(false);
  });
});

describe('isValidIban', () => {
  it('επιστρέφει true για το δημόσιο τεκμηριωμένο παράδειγμα GB29 NWBK 6016 1331 9268 19 (IBAN.com/Wikipedia)', () => {
    expect(isValidIban('GB29 NWBK 6016 1331 9268 19')).toBe(true);
  });

  it('επιστρέφει true για το ελληνικό παράδειγμα GR16 0110 1250 0000 0001 2300 695', () => {
    expect(isValidIban('GR16 0110 1250 0000 0001 2300 695')).toBe(true);
  });

  it('επιστρέφει false όταν αλλάξει ένα ψηφίο στο ελληνικό IBAN', () => {
    expect(isValidIban('GR16 0110 1250 0000 0001 2300 696')).toBe(false);
  });

  it('επιστρέφει false όταν αλλάξει ένα ψηφίο στο GB IBAN', () => {
    expect(isValidIban('GB29 NWBK 6016 1331 9268 10')).toBe(false);
  });

  it('επιστρέφει false για ελληνικό IBAN με λάθος μήκος (όχι 27 χαρακτήρες)', () => {
    expect(isValidIban('GR16 0110 1250 0000 0001 2300')).toBe(false);
  });

  it('επιστρέφει false για input που δεν ταιριάζει καθόλου με τη μορφή IBAN', () => {
    expect(isValidIban('not-an-iban')).toBe(false);
    expect(isValidIban('123456')).toBe(false);
  });

  it('επιστρέφει false για κενό string χωρίς να πετάει', () => {
    expect(() => isValidIban('')).not.toThrow();
    expect(isValidIban('')).toBe(false);
  });
});

describe('isValidGreekIdCard', () => {
  it('επιστρέφει true για δύο γράμματα + 6 ψηφία', () => {
    expect(isValidGreekIdCard('ΑΒ123456')).toBe(true);
  });

  it('επιστρέφει true για ένα γράμμα + κενό + 6 ψηφία', () => {
    expect(isValidGreekIdCard('Χ 123456')).toBe(true);
  });

  it('επιστρέφει true για ένα γράμμα + παύλα + 6 ψηφία', () => {
    expect(isValidGreekIdCard('Χ-123456')).toBe(true);
  });

  it('δέχεται λατινικά ομόγραφα μέσω normalizeHomoglyphs', () => {
    expect(isValidGreekIdCard('X123456')).toBe(true);
    expect(isValidGreekIdCard('AB123456')).toBe(true);
  });

  it('επιστρέφει false όταν τα ψηφία δεν είναι ακριβώς 6', () => {
    expect(isValidGreekIdCard('ΑΒ12345')).toBe(false);
    expect(isValidGreekIdCard('ΑΒ1234567')).toBe(false);
  });

  it('επιστρέφει false για γράμμα εκτός του επιτρεπτού συνόλου', () => {
    expect(isValidGreekIdCard('ΣΔ123456')).toBe(false);
  });

  it('επιστρέφει false για κενό string χωρίς να πετάει', () => {
    expect(() => isValidGreekIdCard('')).not.toThrow();
    expect(isValidGreekIdCard('')).toBe(false);
  });
});

describe('isGreekMobile', () => {
  it('επιστρέφει true για δεκαψήφιο κινητό χωρίς πρόθεμα', () => {
    expect(isGreekMobile('6912345678')).toBe(true);
  });

  it('επιστρέφει true με πρόθεμα +30', () => {
    expect(isGreekMobile('+306912345678')).toBe(true);
  });

  it('επιστρέφει true με πρόθεμα 0030 και κενό πριν το 69', () => {
    expect(isGreekMobile('0030 6912345678')).toBe(true);
  });

  it('επιστρέφει false όταν δεν αρχίζει με 69', () => {
    expect(isGreekMobile('6812345678')).toBe(false);
  });

  it('επιστρέφει false όταν δεν έχει ακριβώς 8 ψηφία μετά το 69', () => {
    expect(isGreekMobile('691234567')).toBe(false);
    expect(isGreekMobile('69123456789')).toBe(false);
  });

  it('επιστρέφει false για κενό string χωρίς να πετάει', () => {
    expect(() => isGreekMobile('')).not.toThrow();
    expect(isGreekMobile('')).toBe(false);
  });
});
