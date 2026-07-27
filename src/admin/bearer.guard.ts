import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import { Request } from 'express';

import { AppConfigService } from '../config/app-config.service';

const BEARER_PREFIX = 'Bearer ';

/**
 * Static bearer token από `ADMIN_BEARER_TOKEN` (non-goal: οτιδήποτε πιο
 * σύνθετο — δες T23).
 *
 * `crypto.timingSafeEqual` πετάει `RangeError` αν τα δύο buffers έχουν
 * διαφορετικό μήκος — και αυτό το exception (ή η απουσία του) διαρρέει
 * το μήκος του σωστού token σε επιτιθέμενο που δοκιμάζει tokens
 * διαφορετικού μήκους. Λύση: κάνουμε πρώτα SHA-256 hash και στα δύο
 * strings — το hash έχει πάντα σταθερό μήκος (32 bytes) ανεξαρτήτως
 * μήκους εισόδου — και μετά συγκρίνουμε τα hashes με `timingSafeEqual`.
 * Έτσι το `timingSafeEqual` δεν σκάει ποτέ από length mismatch και το
 * μήκος του πραγματικού token δεν διαρρέει ούτε έμμεσα.
 */
export function timingSafeTokenEquals(
  provided: string,
  expected: string,
): boolean {
  const providedHash = createHash('sha256').update(provided, 'utf8').digest();
  const expectedHash = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedHash, expectedHash);
}

@Injectable()
export class BearerGuard implements CanActivate {
  constructor(private readonly appConfigService: AppConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers['authorization'];

    if (typeof header !== 'string' || !header.startsWith(BEARER_PREFIX)) {
      throw new UnauthorizedException('Λείπει το Authorization bearer token.');
    }

    const provided = header.slice(BEARER_PREFIX.length);
    const expected = this.appConfigService.adminBearerToken;

    if (!timingSafeTokenEquals(provided, expected)) {
      throw new UnauthorizedException('Άκυρο bearer token.');
    }

    return true;
  }
}
