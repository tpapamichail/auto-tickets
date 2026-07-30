import { shannonEntropy, isHighEntropySecret } from './entropy';

describe('shannonEntropy', () => {
  it('επιστρέφει 0 για κενό string', () => {
    expect(shannonEntropy('')).toBe(0);
  });

  it('επιστρέφει 0 για string με έναν επαναλαμβανόμενο χαρακτήρα', () => {
    expect(shannonEntropy('aaaaaaaaaa')).toBe(0);
  });

  it('επιστρέφει υψηλότερη τιμή για string με πιο ομοιόμορφη κατανομή χαρακτήρων', () => {
    const uniform = shannonEntropy('abcd');
    const skewed = shannonEntropy('aaab');
    expect(uniform).toBeGreaterThan(skewed);
  });
});

describe('isHighEntropySecret', () => {
  it('εντοπίζει ένα πραγματικό τυχαίο μυστικό (μήκος, εντροπία, 4 κατηγορίες)', () => {
    expect(isHighEntropySecret('Xk9#mQ2$vLp8&nR4!zA1')).toBe(true);
  });

  it('επιστρέφει false για string μικρότερο των 20 χαρακτήρων', () => {
    expect(isHighEntropySecret('aB3!x')).toBe(false);
  });

  it('επιστρέφει false όταν η εντροπία είναι χαμηλή (επαναλαμβανόμενο μοτίβο)', () => {
    expect(isHighEntropySecret('aaaa!aaaa!aaaa!aaaa!')).toBe(false);
  });

  it('επιστρέφει false όταν υπάρχουν λιγότερες από 3 κατηγορίες χαρακτήρων', () => {
    expect(isHighEntropySecret('qwertyuiop!asdfghjkl')).toBe(false);
  });

  it('επιστρέφει false για UUID', () => {
    expect(isHighEntropySecret('f47ac10b-58cc-4372-a567-0e02b2c3d479')).toBe(
      false,
    );
  });

  it('επιστρέφει false για git SHA (40 hex)', () => {
    expect(
      isHighEntropySecret('da39a3ee5e6b4b0d3255bfef95601890afd80709'),
    ).toBe(false);
  });

  it('επιστρέφει false για git SHA (64 hex)', () => {
    expect(
      isHighEntropySecret(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b85',
      ),
    ).toBe(false);
  });

  it('επιστρέφει false για σύντομο git SHA (7-12 hex)', () => {
    expect(isHighEntropySecret('a3f9c2e')).toBe(false);
  });

  it('επιστρέφει false για σκέτο hex χωρίς 3η κατηγορία', () => {
    expect(isHighEntropySecret('a1b2c3d4e5f6a1b2c3d4')).toBe(false);
  });

  it('επιστρέφει false για σκέτη ακολουθία ψηφίων (καμία λατινική κατηγορία)', () => {
    expect(isHighEntropySecret('1234567890123456789012')).toBe(false);
  });

  it('επιστρέφει false για σκέτο base64-like αλφαριθμητικό χωρίς 3η κατηγορία', () => {
    expect(isHighEntropySecret('thisisalongstring123')).toBe(false);
  });

  it('επιστρέφει false για message-id', () => {
    expect(isHighEntropySecret('<abc123@example.com>')).toBe(false);
  });

  it('επιστρέφει false για content-type boundary', () => {
    expect(isHighEntropySecret('----=_Part_1234567890')).toBe(false);
    expect(isHighEntropySecret('--__boundary__')).toBe(false);
  });

  it('επιστρέφει false για DKIM/ARC signature value', () => {
    expect(
      isHighEntropySecret('v=1; a=rsa-sha256; d=example.com; s=selector1'),
    ).toBe(false);
  });

  it('επιστρέφει false για domain name', () => {
    expect(isHighEntropySecret('example.com')).toBe(false);
  });

  it('επιστρέφει false για URL', () => {
    expect(isHighEntropySecret('https://example.com/path')).toBe(false);
  });

  it('επιστρέφει false για ελληνική σύνθετη λέξη ≥20 χαρακτήρων', () => {
    expect(isHighEntropySecret('αντισυνταγματικοτητα')).toBe(false);
  });

  it('δεν πετάει σε κενό string', () => {
    expect(() => isHighEntropySecret('')).not.toThrow();
    expect(isHighEntropySecret('')).toBe(false);
  });
});
