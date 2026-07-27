import { Module } from '@nestjs/common';

import { TokenCipher } from '../common/crypto/token-cipher';
import { ConfigModule } from '../config/config.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { ZohoAuthService } from './auth/zoho-auth.service';

/**
 * Zoho integration module: OAuth token manager (T08) και —όταν προστεθούν—
 * οι clients Mail (T09) και Desk (T10).
 *
 * Το `TokenCipher` (T07) καταχωρείται **εδώ** ως provider· είναι το πρώτο
 * module που το χρειάζεται. Αν αργότερα το χρειαστεί και άλλο module,
 * μεταφέρεται σε ένα κοινό `CommonModule` αντί να δηλωθεί δεύτερη φορά
 * (δύο instances = δύο ανεξάρτητα αντικείμενα, όχι δύο κλειδιά — αλλά
 * καλύτερα ένα).
 */
@Module({
  imports: [ConfigModule, PersistenceModule],
  providers: [TokenCipher, ZohoAuthService],
  exports: [ZohoAuthService],
})
export class ZohoModule {}
