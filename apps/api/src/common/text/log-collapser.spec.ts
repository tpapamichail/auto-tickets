import { collapseLogBlocks } from './log-collapser';

describe('collapseLogBlocks — ανίχνευση με timestamp', () => {
  it('συμπιέζει block ≥3 γραμμών με timestamp, κρατώντας τις πρώτες maxLines', () => {
    const lines = [
      'Καλησπέρα, έχω ένα πρόβλημα.',
      '2024-01-01T10:00:00 INFO ξεκίνησε το request',
      '2024-01-01T10:00:01 INFO φόρτωσε τη σελίδα',
      '2024-01-01T10:00:02 ERROR απέτυχε η σύνδεση',
      '2024-01-01T10:00:03 ERROR retry',
      '2024-01-01T10:00:04 ERROR έδωσε timeout',
      'Ευχαριστώ πολύ.',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 2);

    expect(result.text).toBe(
      [
        'Καλησπέρα, έχω ένα πρόβλημα.',
        '2024-01-01T10:00:00 INFO ξεκίνησε το request',
        '2024-01-01T10:00:01 INFO φόρτωσε τη σελίδα',
        '[… 3 γραμμές log/κώδικα παραλείφθηκαν]',
        'Ευχαριστώ πολύ.',
      ].join('\n'),
    );
    expect(result.collapsedLines).toBe(3);
  });

  it('δεν κάνει collapse όταν οι log-like γραμμές είναι μόνο δύο (κατώφλι 3)', () => {
    const lines = [
      'Γεια σας.',
      '2024-01-01T10:00:00 INFO γραμμή ένα',
      '2024-01-01T10:00:01 INFO γραμμή δύο',
      'Ευχαριστώ.',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 1);

    expect(result.text).toBe(text);
    expect(result.collapsedLines).toBe(0);
  });
});

describe('collapseLogBlocks — ανίχνευση με absolute paths', () => {
  it('συμπιέζει block με απόλυτα paths /home /var /usr', () => {
    const lines = [
      'Το error ήταν:',
      '/home/user123/public_html/wp-content/plugins/foo.php:12',
      '/var/www/html/wp-includes/bar.php:34',
      '/usr/local/lib/php/baz.php:56',
      '/home/user123/public_html/index.php:78',
      'Τέλος του log.',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 1);

    expect(result.text).toBe(
      [
        'Το error ήταν:',
        '/home/user123/public_html/wp-content/plugins/foo.php:12',
        '[… 3 γραμμές log/κώδικα παραλείφθηκαν]',
        'Τέλος του log.',
      ].join('\n'),
    );
    expect(result.collapsedLines).toBe(3);
  });
});

describe('collapseLogBlocks — PHP Fatal error / stack traces', () => {
  it('κρατά τη γραμμή "PHP Fatal error" γιατί είναι μέσα στις πρώτες maxLines', () => {
    const lines = [
      'PHP Fatal error:  Allowed memory size exhausted in /home/user/index.php',
      'Stack trace:',
      '#0 /home/user/wp-load.php(50): require()',
      '#1 /home/user/index.php(17): wp_load()',
      '#2 {main}',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 1);

    expect(result.text).toBe(
      [
        'PHP Fatal error:  Allowed memory size exhausted in /home/user/index.php',
        '[… 4 γραμμές log/κώδικα παραλείφθηκαν]',
      ].join('\n'),
    );
    expect(result.collapsedLines).toBe(4);
  });

  it('πιάνει stack frames με "at Object.<anonymous>"', () => {
    const lines = [
      'Σφάλμα στο Node:',
      'at Object.<anonymous> (/home/app/index.js:10:5)',
      'at Module._compile (node:internal/modules/cjs/loader:1105:14)',
      'at Module.load (node:internal/modules/cjs/loader:981:32)',
      'Τέλος.',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 1);

    expect(result.text).toBe(
      [
        'Σφάλμα στο Node:',
        'at Object.<anonymous> (/home/app/index.js:10:5)',
        '[… 2 γραμμές log/κώδικα παραλείφθηκαν]',
        'Τέλος.',
      ].join('\n'),
    );
    expect(result.collapsedLines).toBe(2);
  });
});

describe('collapseLogBlocks — fenced code blocks και <pre>', () => {
  it('συμπιέζει fenced code block (```) ακόμη κι αν το περιεχόμενο δεν μοιάζει με log', () => {
    const lines = [
      'Δες τον κώδικα:',
      '```',
      'const x = 1;',
      'const y = 2;',
      'const z = 3;',
      'console.log(x + y + z);',
      '```',
      'Ευχαριστώ.',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 2);

    expect(result.text).toBe(
      [
        'Δες τον κώδικα:',
        '```',
        'const x = 1;',
        '[… 4 γραμμές log/κώδικα παραλείφθηκαν]',
        'Ευχαριστώ.',
      ].join('\n'),
    );
    expect(result.collapsedLines).toBe(4);
  });

  it('συμπιέζει <pre> block', () => {
    const lines = [
      'Log:',
      '<pre>',
      'γραμμή ένα',
      'γραμμή δύο',
      'γραμμή τρία',
      'γραμμή τέσσερα',
      '</pre>',
      'Τέλος.',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 2);

    expect(result.text).toBe(
      [
        'Log:',
        '<pre>',
        'γραμμή ένα',
        '[… 4 γραμμές log/κώδικα παραλείφθηκαν]',
        'Τέλος.',
      ].join('\n'),
    );
    expect(result.collapsedLines).toBe(4);
  });
});

describe('collapseLogBlocks — γενική συμπεριφορά', () => {
  it('κανονικό ελληνικό κείμενο χωρίς log blocks → κανένα collapse', () => {
    const text = 'Καλησπέρα, θα ήθελα προσφορά για hosting 10GB. Ευχαριστώ.';
    const result = collapseLogBlocks(text, 5);

    expect(result.text).toBe(text);
    expect(result.collapsedLines).toBe(0);
  });

  it('χειρίζεται κενό κείμενο', () => {
    const result = collapseLogBlocks('', 5);
    expect(result).toEqual({ text: '', collapsedLines: 0 });
  });

  it('δεν αλλάζει τίποτα όταν το block χωράει ολόκληρο μέσα στο maxLines', () => {
    const lines = [
      'Έχε:',
      '2024-01-01T10:00:00 INFO α',
      '2024-01-01T10:00:01 INFO β',
      '2024-01-01T10:00:02 INFO γ',
      'Τέλος.',
    ];
    const text = lines.join('\n');

    const result = collapseLogBlocks(text, 3);

    expect(result.text).toBe(text);
    expect(result.collapsedLines).toBe(0);
  });
});
