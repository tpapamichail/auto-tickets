import { stripSignature } from './signature-stripper';

describe('stripSignature', () => {
  it('κόβει στο "-- " (dash-dash-space) σε δική του γραμμή', () => {
    const text =
      'Καλησπέρα, θα ήθελα πληροφορίες για την τιμή του αυτοκινήτου σας.\n\n-- \nΓιάννης Παπαδόπουλος\nΔιευθυντής Πωλήσεων\nΤηλ: 210-1234567';
    expect(stripSignature(text)).toBe(
      'Καλησπέρα, θα ήθελα πληροφορίες για την τιμή του αυτοκινήτου σας.',
    );
  });

  it('δεν καταστρέφει σύντομο μήνυμα όταν το αποτέλεσμα θα ήταν κάτω από 20 χαρακτήρες', () => {
    const text = 'Ok\n\n-- \nΓιάννης';
    expect(stripSignature(text)).toBe(text);
  });

  it('δεν κόβει τίποτα όταν δεν υπάρχει "-- " delimiter', () => {
    const text =
      'Ευχαριστώ πολύ για την άμεση απάντησή σας, θα περιμένω νέα σας.';
    expect(stripSignature(text)).toBe(text);
  });

  it('δεν κόβει σε "--" μέσα σε πρόταση (πρέπει να είναι σε δική του γραμμή με space)', () => {
    const text = 'Αυτό είναι--ένα παράδειγμα με παύλες μέσα στο κείμενο.';
    expect(stripSignature(text)).toBe(text);
  });

  it('κόβει σωστά όταν υπάρχει αγγλικό μήνυμα με signature', () => {
    const text =
      'Hi, could you please send me the price list for the sedan models?\n\n-- \nJohn Smith\nSales Manager\nAcme Motors';
    expect(stripSignature(text)).toBe(
      'Hi, could you please send me the price list for the sedan models?',
    );
  });
});
