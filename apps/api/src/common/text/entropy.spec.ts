import {
  shannonEntropy,
  isHighEntropySecret,
  findEntropySecret,
} from './entropy';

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

/**
 * T61 §1β — ο entropy scanner υπάρχει για **τυχαίες** συμβολοσειρές. Ο
 * δομημένος κώδικας έχει ψηλή εντροπία επειδή ανακατεύει πεζά, κεφαλαία, ψηφία
 * και σύμβολα, αλλά δεν είναι τυχαίος και δεν είναι μυστικό.
 */
describe('isHighEntropySecret — δομημένος κώδικας και μονοπάτια', () => {
  it('επιστρέφει false για stack frame με absolute path', () => {
    expect(
      isHighEntropySecret(
        '/home/pointergr/public_html/wp-content/plugins/woocommerce/includes/class-wc-order.php(1200):',
      ),
    ).toBe(false);
  });

  it('επιστρέφει false για relative path', () => {
    expect(isHighEntropySecret('wp-content/plugins/Woo2Commerce/loader')).toBe(
      false,
    );
  });

  it('επιστρέφει false για PHP member access', () => {
    expect(isHighEntropySecret("WC_Order->get_items('line_item')")).toBe(false);
  });

  it('επιστρέφει false για static call με ::', () => {
    expect(isHighEntropySecret('WC_Order_Factory::get_order_1234')).toBe(false);
  });

  it('επιστρέφει false για κλήση συνάρτησης με παρενθέσεις', () => {
    expect(isHighEntropySecret("update_option('wc_setting_9182')")).toBe(false);
  });

  // Τα tokens γράφονται με `_` και όχι με `-`: ένα `a-b-1234.php` περνά ήδη ως
  // domain (`DOMAIN_OR_URL_PATTERN`), οπότε δεν θα δοκίμαζε την κατάληξη.
  it.each([
    ['php', 'wp_settings_1234567890.php'],
    ['js', 'admin_Bar_1234567890.min.js'],
    ['ts', 'order_Factory_1234567890.ts'],
    ['py', 'migrate_Tenants_1234567890.py'],
    ['sql', 'backup_Pointer_1234567890.sql'],
    ['log', 'error_2026_07_Pointer1234.log'],
  ])('επιστρέφει false για αρχείο με κατάληξη .%s', (_ext, token) => {
    expect(isHighEntropySecret(token)).toBe(false);
  });

  it('εξακολουθεί να πιάνει μυστικό με παύλες και υπογράμμιση', () => {
    expect(isHighEntropySecret('Xk9-mQ2_vLp8-nR4_zA1x')).toBe(true);
  });

  it('εξακολουθεί να πιάνει μυστικό με τελεία μέσα του', () => {
    expect(isHighEntropySecret('Xk9.mQ2$vLp8&nR4!zA1')).toBe(true);
  });
});

/**
 * T61 §3β — το allowlist ελεγχόταν πάνω σε ολόκληρο το whitespace-delimited
 * token, οπότε ένα git SHA σε παρένθεση σβηνόταν ενώ το ίδιο SHA με κενά γύρω
 * του περνούσε καθαρό.
 */
describe('isHighEntropySecret — γειτονική στίξη', () => {
  it('επιστρέφει false για git SHA σε παρένθεση', () => {
    expect(
      isHighEntropySecret('(3f8a1c2d4e5b6a7980c1d2e3f4a5b6c7d8e9f0a1)'),
    ).toBe(false);
  });

  it('επιστρέφει false για git SHA με κλείσιμο παρένθεσης και τελεία', () => {
    expect(
      isHighEntropySecret('3f8a1c2d4e5b6a7980c1d2e3f4a5b6c7d8e9f0a1).'),
    ).toBe(false);
  });

  it('επιστρέφει false για UUID σε αγκύλες', () => {
    expect(isHighEntropySecret('[550e8400-e29b-41d4-a716-446655440000]')).toBe(
      false,
    );
  });

  it('επιστρέφει false για URL μέσα σε παρένθεση', () => {
    expect(isHighEntropySecret('(https://pointer.example/deploy/logs)')).toBe(
      false,
    );
  });

  it('εξακολουθεί να πιάνει μυστικό μέσα σε παρένθεση', () => {
    expect(isHighEntropySecret('(Xk9#mQ2$vLp8&nR4!zA1),')).toBe(true);
  });
});

/**
 * T97 — μια διεύθυνση email δεν είναι τυχαία συμβολοσειρά και δεν ανήκει σε
 * αυτή τη στρώση (D25, κενό 2: emails πελατών δεν αφαιρούνται). Πριν το T97
 * η έκβαση εξαρτιόταν από το μήκος: `Johnkabou@gmail.com` (19) περνούσε από
 * τύχη, `Reanmarkop@gmail.com` (ακριβώς 20) σβηνόταν.
 */
describe('isHighEntropySecret — διεύθυνση email (T97)', () => {
  it('δεν σβήνει διεύθυνση email ακριβώς 20 χαρακτήρων', () => {
    expect(isHighEntropySecret('Reanmarkop@gmail.com')).toBe(false);
  });

  it('δεν σβήνει διεύθυνση email 19 χαρακτήρων (μη-παλινδρόμηση)', () => {
    expect(isHighEntropySecret('Johnkabou@gmail.com')).toBe(false);
  });

  it('δεν σβήνει μεγάλη διεύθυνση email με τελεία στο local part', () => {
    expect(
      isHighEntropySecret('dimitris.papadopoulos@mirrormirrorshop.gr'),
    ).toBe(false);
  });

  it('εξακολουθεί να πιάνει τυχαίο μυστικό 20 χαρακτήρων', () => {
    expect(isHighEntropySecret('Xk9$mPq2vTn7Zs1!aBcD')).toBe(true);
  });
});

describe('findEntropySecret — διεύθυνση email με περιβάλλουσα στίξη (T97)', () => {
  it('δεν σβήνει διεύθυνση email ακολουθούμενη από κόμμα', () => {
    expect(findEntropySecret('Reanmarkop@gmail.com,')).toBe(null);
  });

  it('δεν σβήνει διεύθυνση email μέσα σε παρένθεση', () => {
    expect(findEntropySecret('(Reanmarkop@gmail.com)')).toBe(null);
  });
});

describe('findEntropySecret — το span αγνοεί τη στίξη', () => {
  it('επιστρέφει null για token που δεν είναι μυστικό', () => {
    expect(
      findEntropySecret('(3f8a1c2d4e5b6a7980c1d2e3f4a5b6c7d8e9f0a1)'),
    ).toBe(null);
  });

  it('δίνει span που καλύπτει μόνο το token χωρίς την περιβάλλουσα στίξη', () => {
    expect(findEntropySecret('(Xk9#mQ2$vLp8&nR4!zA1),')).toEqual({
      offset: 1,
      length: 20,
    });
  });

  it('κρατά ολόκληρο το token όταν η στίξη ανήκει στο μυστικό', () => {
    // Το `!` είναι νόμιμος χαρακτήρας κωδικού: αν το κόψιμο της στίξης ρίχνει
    // το token κάτω από το ελάχιστο μήκος, κρίνεται το **ακέραιο** token.
    expect(findEntropySecret('Xk9$mQ2vLp7#Rt4wZs1!')).toEqual({
      offset: 0,
      length: 20,
    });
  });
});
