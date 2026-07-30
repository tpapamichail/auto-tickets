/**
 * Luhn checksum. Δέχεται ΜΟΝΟ ψηφία — το ξεκαθάρισμα από κενά/παύλες είναι
 * ευθύνη του caller.
 */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}
