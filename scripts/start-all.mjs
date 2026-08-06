#!/usr/bin/env node
/**
 * Χτίζει και σηκώνει και τα δύο apps με μία εντολή.
 *
 *   pnpm start:all                          # build, μετά api (:3000) + web (:3001)
 *   pnpm start:all -- --no-build            # μόνο σήκωμα, χωρίς build
 *   pnpm start:all -- --web-port 4000       # άλλη θύρα για το web
 *   pnpm start:all -- --web-host 0.0.0.0    # δέσμευση εκτός localhost (δες παρακάτω)
 *
 * Ισοδύναμο του `pnpm build && pnpm start:prod` μαζί με
 * `HOST=127.0.0.1 PORT=3001 pnpm --filter @auto-tickets/web preview`, αλλά με
 * τα δύο processes σε ένα terminal και **κοινή μοίρα**: ένα Ctrl+C τα σταματά
 * και τα δύο, και αν πέσει το ένα σταματά και το άλλο. Χωρίς αυτό, ένα api
 * που κρασάρει αφήνει πίσω του ένα web που δείχνει σφάλματα δικτύου σαν να
 * φταίει το UI.
 *
 * Zero-dep, όπως όλα τα `scripts/` — καμία εξάρτηση σε concurrently ή npm-run-all
 * για κάτι που το `child_process` κάνει σε τριάντα γραμμές.
 *
 * ── Γιατί μέσα από το `pnpm --filter` και όχι απευθείας `node dist/main` ──
 * Το `.env` ζει στο `apps/api/` (D21) και το api το βρίσκει μόνο όταν το cwd
 * είναι εκεί. Το `--filter` του pnpm αλλάζει το cwd στο package, οπότε η ίδια
 * εντολή δουλεύει από όπου κι αν κληθεί.
 *
 * ── Το `--web-host` δεν φιλτράρεται ──
 * Ο Nitro ακούει σε 0.0.0.0 αν δεν του δοθεί HOST, και το web **δεν έχει
 * authentication** (D22) — μαζί του εκτίθεται και το admin API πίσω από τον
 * proxy του. Η προεπιλογή εδώ είναι 127.0.0.1 ακριβώς γι' αυτό. Όποιος δίνει
 * ρητά άλλον host ξέρει τι κάνει· το script δεν κρύβει την επιλογή πίσω από
 * έλεγχο που θα παρακαμπτόταν με μια μεταβλητή περιβάλλοντος.
 */

import { spawn } from 'node:child_process';

/** Προεπιλογές: ό,τι λέει το CLAUDE.md για το τοπικό σήκωμα. */
const DEFAULTS = {
  build: true,
  webHost: '127.0.0.1',
  webPort: '3001',
};

/** Ορίσματα που θέλουν τιμή, και σε ποιο πεδίο πάει η καθεμιά. */
const VALUE_FLAGS = {
  '--web-host': 'webHost',
  '--web-port': 'webPort',
};

/**
 * Άγνωστο όρισμα πετά αντί να αγνοηθεί: ένα `--web-prot 4000` που περνά
 * σιωπηλά σηκώνει το web στην προεπιλεγμένη θύρα και ο χρήστης ψάχνει γιατί
 * «δεν δούλεψε η ρύθμιση».
 */
export function parseArgs(argv) {
  const options = { ...DEFAULTS };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    // Το `pnpm start:all -- --no-build` περνά το `--` αυτούσιο στο script.
    // Είναι ο τεκμηριωμένος τρόπος κλήσης, οπότε δεν επιτρέπεται να σκάει.
    if (arg === '--') {
      continue;
    }

    if (arg === '--no-build') {
      options.build = false;
      continue;
    }

    const field = VALUE_FLAGS[arg];
    if (field === undefined) {
      throw new Error(
        `Άγνωστο όρισμα "${arg}". Δεκτά: --no-build, --web-host, --web-port.`,
      );
    }

    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Το όρισμα "${arg}" θέλει τιμή.`);
    }

    options[field] = value;
    i += 1;
  }

  return options;
}

/**
 * Τα δύο processes, με τη σειρά που ξεκινούν. Pure: επιστρέφει περιγραφές,
 * δεν ξεκινά τίποτα — γι' αυτό ελέγχεται με tests χωρίς να σηκωθεί υπηρεσία.
 *
 * Το api δεν παίρνει env: θύρα και ρυθμίσεις τα διαβάζει από το δικό του
 * `.env` (D21, D17). Το web παίρνει HOST/PORT ως env γιατί έτσι τα δέχεται ο
 * Nitro — δεν υπάρχουν αντίστοιχα ορίσματα του `nuxt preview`.
 */
export function serviceCommands({ webHost, webPort }) {
  return [
    {
      name: 'api',
      command: 'pnpm',
      args: ['--filter', '@auto-tickets/api', 'start:prod'],
      env: {},
    },
    {
      name: 'web',
      command: 'pnpm',
      args: ['--filter', '@auto-tickets/web', 'preview'],
      env: { HOST: webHost, PORT: webPort },
    },
  ];
}

// ── Από εδώ και κάτω: εκτέλεση. Δεν τρέχει σε import από τα tests. ──

const C = process.stdout.isTTY
  ? { dim: '\x1b[2m', cyan: '\x1b[36m', green: '\x1b[32m', r: '\x1b[0m' }
  : { dim: '', cyan: '', green: '', r: '' };

/**
 * Κάθε υπηρεσία ξεκινά ως **αρχηγός δικής της process group** (`detached`).
 *
 * Χωρίς αυτό, το `child.kill()` σκοτώνει μόνο το `pnpm` και το πραγματικό
 * server process (`node dist/main`, `node server/index.mjs`) μένει ορφανό να
 * κρατά τη θύρα — επιβεβαιωμένο ζωντανά, 2026-08-06: μετά από Ctrl+C το
 * `:3001` εξακολουθούσε να απαντά. Με την ομάδα, το `process.kill(-pid)`
 * φτάνει σε παιδιά και εγγόνια μαζί.
 *
 * Το `detached` βγάζει επίσης τα παιδιά από τη foreground group του terminal,
 * οπότε το Ctrl+C φτάνει **μόνο** σε εμάς και ο τερματισμός γίνεται με μία
 * σειρά, ελεγχόμενα, αντί για δύο σήματα που φτάνουν παράλληλα.
 */
function run(command, args, env = {}) {
  return spawn(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
    shell: process.platform === 'win32',
    detached: process.platform !== 'win32',
  });
}

/**
 * Σκοτώνει ολόκληρη την ομάδα του παιδιού. Το `ESRCH` σημαίνει ότι η ομάδα
 * έφυγε ήδη — φυσιολογικό όταν τερματίζουμε λόγω κρασαρίσματος του ίδιου
 * process, όχι σφάλμα.
 */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  try {
    if (process.platform === 'win32') {
      child.kill('SIGTERM');
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch (error) {
    if (error.code !== 'ESRCH') {
      throw error;
    }
  }
}

/** Το build τρέχει μέχρι τέλους· μη μηδενικός κωδικός σταματά τα πάντα. */
function build() {
  return new Promise((resolve, reject) => {
    console.log(`${C.cyan}── build ──${C.r}`);
    const child = run('pnpm', ['build']);

    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Το build απέτυχε (exit ${code}).`));
      }
    });
    child.on('error', reject);
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.build) {
    await build();
  }

  const children = [];
  let stopping = false;
  let alive = 0;

  /**
   * Ένας listener για SIGINT/SIGTERM είναι **ενεργό handle** στο event loop του
   * Node: όσο υπάρχει, το process δεν τερματίζει ποτέ μόνο του. Χωρίς αυτή την
   * αφαίρεση, το `start-all` επιβίωνε και των δύο παιδιών του και έμενε
   * ζόμπι στο terminal (επιβεβαιωμένο ζωντανά, 2026-08-06).
   */
  const releaseSignals = () => {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.removeAllListeners(signal);
    }
  };

  /**
   * Κοινή μοίρα: ό,τι κι αν σκοτώσει το ένα (Ctrl+C, κρασάρισμα, exit),
   * φεύγουν και τα δύο. Το `stopping` εμποδίζει την αναδρομή όταν το SIGTERM
   * που στέλνουμε εμείς πυροδοτήσει το `exit` του δεύτερου παιδιού.
   */
  const stopAll = (code) => {
    if (stopping) {
      return;
    }
    stopping = true;

    for (const child of children) {
      killTree(child);
    }

    process.exitCode = code ?? 0;

    if (alive === 0) {
      releaseSignals();
    }
  };

  for (const service of serviceCommands(options)) {
    console.log(
      `${C.green}── ${service.name} ──${C.r} ` +
        `${C.dim}${service.command} ${service.args.join(' ')}${C.r}`,
    );

    const child = run(service.command, service.args, service.env);
    children.push(child);
    alive += 1;

    child.on('exit', (code, signal) => {
      alive -= 1;

      if (!stopping) {
        console.log(
          `\n${C.cyan}Το "${service.name}" τερμάτισε ` +
            `(${signal ?? `exit ${code}`}) — σταματώ και το υπόλοιπο.${C.r}`,
        );
      }
      stopAll(code === null ? 1 : code);

      // Το τελευταίο παιδί που φεύγει ξεκλειδώνει το event loop.
      if (alive === 0) {
        releaseSignals();
      }
    });

    child.on('error', (error) => {
      console.error(`Το "${service.name}" δεν ξεκίνησε: ${error.message}`);
      stopAll(1);
    });
  }

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => stopAll(0));
  }
}

// `import.meta.main` δεν υπάρχει σε Node 22 — η σύγκριση με το argv[1] είναι ο
// φορητός τρόπος να ξεχωρίσει το «με έτρεξαν» από το «με έκαναν import».
if (process.argv[1] && import.meta.url.endsWith(new URL(`file://${process.argv[1]}`).pathname)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
