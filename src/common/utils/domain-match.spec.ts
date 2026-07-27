import {
  extractDomain,
  extractEmailAddress,
  matchesAnyDomain,
  matchesDomain,
} from './domain-match';

describe('extractEmailAddress', () => {
  it('επιστρέφει τη διεύθυνση σε πεζά όταν είναι ήδη καθαρή', () => {
    expect(extractEmailAddress('  Buyer@Example.COM ')).toBe(
      'buyer@example.com',
    );
  });

  it('αφαιρεί το display name από μορφή "Όνομα" <x@y.com>', () => {
    expect(extractEmailAddress('"Νίκος Παπάς" <nikos@example.com>')).toBe(
      'nikos@example.com',
    );
  });

  it('επιστρέφει null όταν λείπει το @', () => {
    expect(extractEmailAddress('not-an-address')).toBeNull();
  });

  it('επιστρέφει null για κενή διεύθυνση', () => {
    expect(extractEmailAddress('   ')).toBeNull();
  });
});

describe('extractDomain', () => {
  it('επιστρέφει το domain σε πεζά', () => {
    expect(extractDomain('Buyer@Mail.Example.COM')).toBe('mail.example.com');
  });

  it('αφαιρεί το trailing dot του FQDN', () => {
    expect(extractDomain('buyer@example.com.')).toBe('example.com');
  });

  it('κρατά μόνο ό,τι είναι μετά το τελευταίο @', () => {
    expect(extractDomain('"weird@name" <a@b.example.com>')).toBe(
      'b.example.com',
    );
  });

  it('επιστρέφει null όταν δεν υπάρχει domain', () => {
    expect(extractDomain('buyer@')).toBeNull();
    expect(extractDomain('buyer')).toBeNull();
  });
});

describe('matchesDomain', () => {
  it('ταιριάζει ακριβές domain', () => {
    expect(matchesDomain('news@mailchimp.com', 'mailchimp.com')).toBe(true);
  });

  it('ταιριάζει subdomain', () => {
    expect(matchesDomain('news@bounce.mailchimp.com', 'mailchimp.com')).toBe(
      true,
    );
  });

  it('ταιριάζει subdomain πολλαπλών επιπέδων', () => {
    expect(matchesDomain('news@a.b.mailchimp.com', 'mailchimp.com')).toBe(true);
  });

  it('ΔΕΝ ταιριάζει domain που απλώς τελειώνει σε ίδιο κείμενο (notmailchimp.com)', () => {
    expect(matchesDomain('news@notmailchimp.com', 'mailchimp.com')).toBe(false);
  });

  it('ΔΕΝ ταιριάζει domain που περιέχει το pattern χωρίς όριο τελείας', () => {
    expect(matchesDomain('news@xmailchimp.com', 'mailchimp.com')).toBe(false);
    expect(matchesDomain('news@mailchimp.company', 'mailchimp.com')).toBe(
      false,
    );
  });

  it('αγνοεί πεζά/κεφαλαία και στα δύο μέρη', () => {
    expect(matchesDomain('News@BOUNCE.MailChimp.com', 'MailChimp.COM')).toBe(
      true,
    );
  });

  it('αγνοεί το trailing dot της διεύθυνσης και του pattern', () => {
    expect(matchesDomain('news@mailchimp.com.', 'mailchimp.com')).toBe(true);
    expect(matchesDomain('news@mailchimp.com', 'mailchimp.com.')).toBe(true);
  });

  it('δέχεται pattern με leading dot ως ίδιο domain', () => {
    expect(matchesDomain('news@mailchimp.com', '.mailchimp.com')).toBe(true);
    expect(matchesDomain('news@bounce.mailchimp.com', '.mailchimp.com')).toBe(
      true,
    );
  });

  it('δέχεται διεύθυνση με display name', () => {
    expect(
      matchesDomain('"Mail Chimp" <news@mailchimp.com>', 'mailchimp.com'),
    ).toBe(true);
  });

  it('επιστρέφει false για κενή ή άκυρη διεύθυνση', () => {
    expect(matchesDomain('', 'mailchimp.com')).toBe(false);
    expect(matchesDomain('   ', 'mailchimp.com')).toBe(false);
    expect(matchesDomain('not-an-address', 'mailchimp.com')).toBe(false);
  });

  it('επιστρέφει false για κενό ή άκυρο pattern', () => {
    expect(matchesDomain('news@mailchimp.com', '')).toBe(false);
    expect(matchesDomain('news@mailchimp.com', '   ')).toBe(false);
    expect(matchesDomain('news@mailchimp.com', '.')).toBe(false);
  });
});

describe('matchesAnyDomain', () => {
  it('επιστρέφει true όταν ταιριάζει έστω ένα pattern', () => {
    expect(
      matchesAnyDomain('news@bounce.mailchimp.com', [
        'example.com',
        'mailchimp.com',
      ]),
    ).toBe(true);
  });

  it('επιστρέφει false όταν δεν ταιριάζει κανένα pattern', () => {
    expect(
      matchesAnyDomain('buyer@notmailchimp.com', [
        'example.com',
        'mailchimp.com',
      ]),
    ).toBe(false);
  });

  it('επιστρέφει false όταν η λίστα είναι κενή', () => {
    expect(matchesAnyDomain('news@mailchimp.com', [])).toBe(false);
  });
});
