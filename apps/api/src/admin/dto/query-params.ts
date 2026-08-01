import { UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import type {
  AdminQueryErrorBody,
  QueryParamError,
} from '@auto-tickets/shared';

/**
 * Οι κοινοί έλεγχοι των query params των `/admin/*` read endpoints — τα
 * μηνύματα σφάλματος ζουν **μία φορά**.
 *
 * Ξεκίνησαν στο `messages.controller.ts` (T42) και βγήκαν εδώ όταν το replay
 * lab (T89) χρειάστηκε τα ίδια ακριβώς: `page`/`pageSize`, εύρος ημερομηνιών,
 * enums του συμβολαίου. Δύο αντίγραφα των ίδιων ελληνικών μηνυμάτων θα
 * αποκλίνανε στην πρώτη διόρθωση.
 *
 * Καμία συνάρτηση εδώ δεν πετάει από μόνη της (εκτός του `unprocessable`): τα
 * σφάλματα **μαζεύονται** και αναφέρονται όλα μαζί, ώστε το UI να τα δείξει σε
 * μία φορά αντί ο χρήστης να τα ανακαλύπτει ένα-ένα.
 */

/**
 * **Ό,τι δεν καταλαβαίνουμε γίνεται `422`, ποτέ σιωπηλή αγνόηση.** Μια λίστα
 * «όλων» που ο χρήστης νόμιζε φιλτραρισμένη είναι χειρότερη από ένα σφάλμα:
 * θα διάβαζε «δεν υπάρχει τίποτα σε NEEDS_REVIEW» από μια σελίδα που στην
 * πραγματικότητα δεν φιλτράρισε τίποτα.
 *
 * `422` και όχι `400`: το query είναι συντακτικά σωστό — ζητά κάτι που δεν
 * υπάρχει. Ίδιος κωδικός με το βήμα 2 του `PUT /admin/settings` (T31), όπου
 * ισχύει το ίδιο σκεπτικό.
 */
export function unprocessable(errors: readonly QueryParamError[]): never {
  throw new UnprocessableEntityException({
    statusCode: 422,
    message: 'Οι παράμετροι αναζήτησης δεν είναι έγκυρες.',
    errors,
  } satisfies AdminQueryErrorBody);
}

/** `?x=a&x=b` δίνει array· κρατάμε μόνο απλές τιμές κειμένου. */
export function stringOf(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function parseEnum<Value extends string>(
  schema: z.ZodType<Value>,
  raw: unknown,
  param: string,
  allowed: readonly string[],
  errors: QueryParamError[],
): Value | undefined {
  const value = stringOf(raw);
  if (value === undefined) {
    if (raw !== undefined && raw !== '') {
      errors.push({ param, message: 'πρέπει να είναι κείμενο' });
    }
    return undefined;
  }

  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    errors.push({
      param,
      message: `άγνωστη τιμή "${value}" — επιτρέπονται: ${allowed.join(', ')}`,
    });
    return undefined;
  }

  return parsed.data;
}

export function parseInteger(
  raw: unknown,
  param: string,
  min: number,
  max: number,
  fallback: number,
  errors: QueryParamError[],
): number {
  const value = stringOf(raw);
  if (value === undefined) {
    if (raw !== undefined && raw !== '') {
      errors.push({ param, message: 'πρέπει να είναι αριθμός' });
    }
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    errors.push({
      param,
      message: `πρέπει να είναι ακέραιος από ${min} έως ${max}`,
    });
    return fallback;
  }

  return parsed;
}

export function parseIsoDate(
  raw: unknown,
  param: string,
  errors: QueryParamError[],
): Date | undefined {
  const value = stringOf(raw);
  if (value === undefined) {
    if (raw !== undefined && raw !== '') {
      errors.push({ param, message: 'πρέπει να είναι ημερομηνία ISO' });
    }
    return undefined;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    errors.push({
      param,
      message: `"${value}" δεν είναι έγκυρη ημερομηνία ISO`,
    });
    return undefined;
  }

  return date;
}
