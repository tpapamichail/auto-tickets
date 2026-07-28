import { Module } from '@nestjs/common';

import { TokenCipher } from '../common/crypto/token-cipher';
import { ConfigModule } from '../config/config.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { ZohoAuthService } from './auth/zoho-auth.service';
import { ZohoDeskClient } from './desk/zoho-desk.client';
import { ZohoMailClient } from './mail/zoho-mail.client';
import { ZohoHttpClientFactory } from './zoho-http.client';

/**
 * Zoho integration module: OAuth token manager (T08), το κοινό HTTP
 * layer (retry/backoff/`ZohoApiError`) και —όταν προστεθούν— οι clients
 * Mail (T09) και Desk (T10).
 *
 * Το `ZohoHttpClientFactory` είναι το μόνο σημείο που ενώνει token
 * manager και HTTP: κάθε client φτιάχνει μέσω αυτού το **δικό** του
 * instance, δεμένο σε ένα service, οπότε ένα 401 του Mail δεν μπορεί να
 * ακυρώσει το token του Desk.
 *
 * Το `TokenCipher` (T07) καταχωρείται **εδώ** ως provider· είναι το πρώτο
 * module που το χρειάζεται. Αν αργότερα το χρειαστεί και άλλο module,
 * μεταφέρεται σε ένα κοινό `CommonModule` αντί να δηλωθεί δεύτερη φορά
 * (δύο instances = δύο ανεξάρτητα αντικείμενα, όχι δύο κλειδιά — αλλά
 * καλύτερα ένα).
 */
@Module({
  imports: [ConfigModule, PersistenceModule],
  providers: [
    TokenCipher,
    ZohoAuthService,
    ZohoHttpClientFactory,
    ZohoMailClient,
    ZohoDeskClient,
  ],
  exports: [
    ZohoAuthService,
    ZohoHttpClientFactory,
    ZohoMailClient,
    ZohoDeskClient,
  ],
})
export class ZohoModule {}
