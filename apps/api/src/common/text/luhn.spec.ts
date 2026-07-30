import { passesLuhn } from './luhn';

describe('passesLuhn', () => {
  it('επιστρέφει true για γνωστό αριθμό κάρτας δοκιμών που περνάει το Luhn', () => {
    expect(passesLuhn('4111111111111111')).toBe(true);
  });

  it('επιστρέφει false όταν το τελευταίο ψηφίο δεν ταιριάζει με το checksum', () => {
    expect(passesLuhn('4111111111111112')).toBe(false);
  });

  it('επιστρέφει true για 11ψήφιο αριθμό με σωστό Luhn (μοτίβο ΑΜΚΑ)', () => {
    // 11 ψηφία όπου το checksum βγαίνει σωστό — χρησιμοποιείται αργότερα από isValidAmka.
    expect(passesLuhn('01019000007')).toBe(true);
  });

  it('δεν πετάει σε κενό string', () => {
    expect(() => passesLuhn('')).not.toThrow();
  });
});
