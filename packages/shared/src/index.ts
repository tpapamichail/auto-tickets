/**
 * `@auto-tickets/shared` — το wire contract ανάμεσα στο api και στο UI.
 *
 * Μόνο τύποι (και οι closed λίστες τιμών τους). Κανένα zod, καμία εξάρτηση,
 * κανένα runtime validation: αυτά μένουν στο `apps/api`, που παραμένει η πηγή
 * αλήθειας. Σκοπός του package είναι μια αλλαγή στο συμβόλαιο να σπάει
 * **compile** και στις δύο πλευρές, αντί να ανακαλύπτεται στο runtime.
 */

export * from './message';
export * from './settings';
export * from './admin';
export * from './replay';
