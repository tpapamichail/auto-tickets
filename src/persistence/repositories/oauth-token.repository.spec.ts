import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { PersistenceModule } from '../persistence.module';
import { OauthToken, OauthTokenDocument } from '../schemas/oauth-token.schema';
import { OAuthTokenRepository } from './oauth-token.repository';

describe('OAuthTokenRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: OAuthTokenRepository;
  let model: Model<OauthTokenDocument>;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
      providers: [OAuthTokenRepository],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(OAuthTokenRepository);
    model = moduleRef.get<Model<OauthTokenDocument>>(
      getModelToken(OauthToken.name),
    );

    await connection.syncIndexes();
  }, 60_000);

  afterAll(async () => {
    if (connection) {
      await connection.close();
    }
    if (mongod) {
      await mongod.stop();
    }
  });

  afterEach(async () => {
    await model.deleteMany({});
  });

  describe('get', () => {
    it('επιστρέφει null όταν δεν υπάρχει token για το service', async () => {
      await expect(repository.get('MAIL')).resolves.toBeNull();
    });

    it('επιστρέφει το αποθηκευμένο access token και ημερομηνία λήξης', async () => {
      const expiresAt = new Date('2026-01-01T00:00:00Z');
      await repository.save('MAIL', { accessToken: 'enc-1', expiresAt });

      await expect(repository.get('MAIL')).resolves.toEqual({
        accessToken: 'enc-1',
        expiresAt,
      });
    });
  });

  describe('save', () => {
    it('κάνει upsert — δεύτερη κλήση για το ίδιο service αντικαθιστά το token χωρίς exception', async () => {
      await repository.save('MAIL', {
        accessToken: 'v1',
        expiresAt: new Date(),
      });

      await expect(
        repository.save('MAIL', { accessToken: 'v2', expiresAt: new Date() }),
      ).resolves.toBeUndefined();

      const stored = await repository.get('MAIL');
      expect(stored?.accessToken).toBe('v2');

      const count = await model.countDocuments({ service: 'MAIL' });
      expect(count).toBe(1);
    });

    it('κρατά ανεξάρτητες εγγραφές για MAIL και DESK (D2)', async () => {
      await repository.save('MAIL', {
        accessToken: 'mail-token',
        expiresAt: new Date(),
      });
      await repository.save('DESK', {
        accessToken: 'desk-token',
        expiresAt: new Date(),
      });

      expect((await repository.get('MAIL'))?.accessToken).toBe('mail-token');
      expect((await repository.get('DESK'))?.accessToken).toBe('desk-token');
    });
  });

  describe('clear', () => {
    it('διαγράφει μόνο το token του δοθέντος service — δεν αγγίζει το άλλο (D2)', async () => {
      await repository.save('MAIL', {
        accessToken: 'mail-token',
        expiresAt: new Date(),
      });
      await repository.save('DESK', {
        accessToken: 'desk-token',
        expiresAt: new Date(),
      });

      await repository.clear('MAIL');

      await expect(repository.get('MAIL')).resolves.toBeNull();
      expect((await repository.get('DESK'))?.accessToken).toBe('desk-token');
    });

    it('δεν πετάει exception όταν δεν υπάρχει τίποτα να διαγραφεί', async () => {
      await expect(repository.clear('DESK')).resolves.toBeUndefined();
    });
  });
});
