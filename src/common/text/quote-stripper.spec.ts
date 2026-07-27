import { stripQuotedReply } from './quote-stripper';

describe('stripQuotedReply', () => {
  it('κόβει στο αγγλικό "On ... wrote:"', () => {
    const text =
      'Ευχαριστώ για την απάντηση.\n\nOn Mon, Jan 1, 2024 at 10:00 AM, John Doe <john@example.com> wrote:\n> παλιό μήνυμα\n> ακόμα παλιότερο';
    expect(stripQuotedReply(text)).toBe('Ευχαριστώ για την απάντηση.');
  });

  it('κόβει στο ελληνικό "Στις ... έγραψε:"', () => {
    const text =
      'Ευχαριστώ πολύ.\n\nΣτις Δευτέρα, 1 Ιανουαρίου 2024, ο/η Γιάννης Παπαδόπουλος <giannis@example.com> έγραψε:\n> παλιό μήνυμα';
    expect(stripQuotedReply(text)).toBe('Ευχαριστώ πολύ.');
  });

  it('κόβει στο "-----Original Message-----"', () => {
    const text =
      'Νέο μήνυμα εδώ.\n\n-----Original Message-----\nFrom: a@b.com\nπαλιό περιεχόμενο';
    expect(stripQuotedReply(text)).toBe('Νέο μήνυμα εδώ.');
  });

  it('κόβει στο Outlook divider (γραμμή από κάτω παύλες)', () => {
    const text =
      'Το μήνυμά μου.\n\n________________________________\nFrom: a@b.com\nSent: χθες\nπαλιό περιεχόμενο';
    expect(stripQuotedReply(text)).toBe('Το μήνυμά μου.');
  });

  it('κόβει στο From/Sent/To block χωρίς Original Message ή divider', () => {
    const text =
      'Απάντηση εδώ.\n\nFrom: Jane Doe <jane@example.com>\nSent: Tuesday, January 2, 2024 9:00 AM\nTo: John Doe <john@example.com>\nSubject: Re: κάτι\n\nπαλιό περιεχόμενο';
    expect(stripQuotedReply(text)).toBe('Απάντηση εδώ.');
  });

  it('κόβει συνεχόμενο block γραμμών που ξεκινούν με > στο τέλος', () => {
    const text =
      'Το σχόλιό μου.\n\n> παλιά γραμμή 1\n> παλιά γραμμή 2\n> παλιά γραμμή 3';
    expect(stripQuotedReply(text)).toBe('Το σχόλιό μου.');
  });

  it('δεν κόβει τίποτα όταν δεν υπάρχει κανένα quote marker', () => {
    const text = 'Απλό μήνυμα χωρίς παράθεση.\nΔεύτερη γραμμή.';
    expect(stripQuotedReply(text)).toBe(text);
  });

  it('κόβει στο νωρίτερο marker όταν υπάρχουν πολλαπλά', () => {
    const text =
      'Πρώτο μέρος.\n\nOn Mon, Jan 1, 2024, John wrote:\n> quoted\n\n-----Original Message-----\nπιο παλιό';
    expect(stripQuotedReply(text)).toBe('Πρώτο μέρος.');
  });
});
