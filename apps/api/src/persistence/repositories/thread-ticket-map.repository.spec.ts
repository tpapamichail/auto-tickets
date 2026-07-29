import { Test } from '@nestjs/testing';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { PersistenceModule } from '../persistence.module';
import {
  ThreadTicketMap,
  ThreadTicketMapDocument,
} from '../schemas/thread-ticket-map.schema';
import { ThreadTicketMapRepository } from './thread-ticket-map.repository';

describe('ThreadTicketMapRepository (integration, mongodb-memory-server)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let repository: ThreadTicketMapRepository;
  let model: Model<ThreadTicketMapDocument>;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(uri), PersistenceModule],
      providers: [ThreadTicketMapRepository],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    repository = moduleRef.get(ThreadTicketMapRepository);
    model = moduleRef.get<Model<ThreadTicketMapDocument>>(
      getModelToken(ThreadTicketMap.name),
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
    jest.restoreAllMocks();
  });

  describe('findByThreadId', () => {
    it('επιστρέφει null όταν δεν υπάρχει mapping για το thread', async () => {
      await expect(
        repository.findByThreadId('unknown-thread'),
      ).resolves.toBeNull();
    });

    it('επιστρέφει το mapping όταν υπάρχει', async () => {
      await repository.upsert({
        zohoThreadId: 'thread-1',
        deskTicketId: 'ticket-1',
        contactId: 'contact-1',
      });

      const result = await repository.findByThreadId('thread-1');
      expect(result?.deskTicketId).toBe('ticket-1');
      expect(result?.contactId).toBe('contact-1');
    });
  });

  describe('upsert', () => {
    it('δημιουργεί νέο mapping όταν δεν υπάρχει ήδη για το thread', async () => {
      await repository.upsert({
        zohoThreadId: 'thread-2',
        deskTicketId: 'ticket-2',
      });

      const stored = await model.findOne({ zohoThreadId: 'thread-2' });
      expect(stored?.deskTicketId).toBe('ticket-2');
      expect(stored?.contactId).toBeNull();
    });

    it('είναι ανεκτικό σε duplicate key error χωρίς να πετάξει exception (race μεταξύ δύο ταυτόχρονων γραφών)', async () => {
      const input = {
        zohoThreadId: 'thread-race',
        deskTicketId: 'ticket-race',
      };

      await expect(
        Promise.all([repository.upsert(input), repository.upsert(input)]),
      ).resolves.toBeDefined();

      const count = await model.countDocuments({ zohoThreadId: 'thread-race' });
      expect(count).toBe(1);
    });

    it('ξαναπετά σφάλμα που δεν είναι duplicate key', async () => {
      jest
        .spyOn(model, 'updateOne')
        .mockImplementationOnce(
          () =>
            Promise.reject(
              Object.assign(new Error('boom'), { code: 99999 }),
            ) as unknown as ReturnType<typeof model.updateOne>,
        );

      await expect(
        repository.upsert({
          zohoThreadId: 'thread-x',
          deskTicketId: 'ticket-x',
        }),
      ).rejects.toThrow('boom');
    });
  });
});
