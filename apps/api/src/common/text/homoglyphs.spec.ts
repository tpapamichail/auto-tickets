import { normalizeHomoglyphs } from './homoglyphs';

describe('normalizeHomoglyphs', () => {
  it('μετατρέπει λατινικά κεφαλαία ομόγραφα σε ελληνικά', () => {
    expect(normalizeHomoglyphs('ABEZHIKMNOPTYX')).toBe('ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ');
  });

  it('μετατρέπει λατινικά πεζά ομόγραφα σε ελληνικά πεζά', () => {
    expect(normalizeHomoglyphs('abezhikmnoptyx')).toBe('αβεζηικμνορτυχ');
  });

  it('αφήνει ανέγγιχτους χαρακτήρες που δεν έχουν ομόγραφο', () => {
    expect(normalizeHomoglyphs('123-ΑΒ')).toBe('123-ΑΒ');
  });

  it('διατηρεί το μήκος 1:1 σε mixed λατινικό/ελληνικό/ψηφία input', () => {
    const input = 'AB123 κείμενο-T99';
    const result = normalizeHomoglyphs(input);

    expect(result.length).toBe(input.length);
  });

  it('μετατρέπει μόνο τα γράμματα που ανήκουν στο mapping, τα υπόλοιπα λατινικά μένουν ίδια', () => {
    // 'password' έχει λατινικά p/a/o που θα μετατραπούν σε ρ/α/ο — δείχνει γιατί
    // η συνάρτηση εφαρμόζεται μόνο σε μεμονωμένο candidate, ποτέ σε ολόκληρη λέξη κλειδί
    // (αλλιώς θα έσπαγε το PASSWORD_KEYWORD του redactor.ts).
    expect(normalizeHomoglyphs('password')).toBe('ραsswοrd');
  });

  it('δεν πετάει σε κενό string', () => {
    expect(() => normalizeHomoglyphs('')).not.toThrow();
    expect(normalizeHomoglyphs('')).toBe('');
  });
});
