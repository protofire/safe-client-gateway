import { faker } from '@faker-js/faker';
import { DataSource } from 'typeorm';
import type { ConfigService } from '@nestjs/config';
import configuration from '@/config/entities/__tests__/configuration';
import { postgresConfig } from '@/config/entities/postgres.config';
import { PostgresDatabaseService } from '@/datasources/db/v2/postgres-database.service';
import { DatabaseMigrator } from '@/datasources/db/v2/database-migrator.service';
import type { ILoggingService } from '@/logging/logging.interface';
import { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';
import { PasskeysRepository } from '@/modules/passkeys/domain/passkeys.repository';
import {
  createPasskeyDtoBuilder,
  PASSKEY_VECTORS,
} from '@/modules/passkeys/routes/entities/__tests__/create-passkey.dto.builder';

const mockLoggingService = {
  debug: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
} as jest.MockedObjectDeep<ILoggingService>;

describe('PasskeysRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let passkeysRepository: PasskeysRepository;

  const testDatabaseName = faker.string.alpha({
    length: 10,
    casing: 'lower',
  });
  const testConfiguration = configuration();

  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [Passkey],
  });

  beforeAll(async () => {
    const testDataSource = new DataSource({
      ...postgresConfig({
        ...testConfiguration.db.connection.postgres,
        type: 'postgres',
        database: 'postgres',
      }),
    });
    const testPostgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      testDataSource,
    );
    await testPostgresDatabaseService.initializeDatabaseConnection();
    await testPostgresDatabaseService
      .getDataSource()
      .query(`CREATE DATABASE ${testDatabaseName}`);
    await testPostgresDatabaseService.destroyDatabaseConnection();

    postgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      dataSource,
    );
    await postgresDatabaseService.initializeDatabaseConnection();

    const mockConfigService = {
      getOrThrow: jest.fn().mockImplementation((key: string) => {
        if (key === 'db.migrator.numberOfRetries') {
          return testConfiguration.db.migrator.numberOfRetries;
        }
        if (key === 'db.migrator.retryAfterMs') {
          return testConfiguration.db.migrator.retryAfterMs;
        }
      }),
    } as jest.MockedObjectDeep<ConfigService>;
    await new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      mockConfigService,
    ).migrate();
    passkeysRepository = new PasskeysRepository(postgresDatabaseService);
  });

  afterEach(async () => {
    await dataSource
      .getRepository(Passkey)
      .createQueryBuilder()
      .delete()
      .where('1=1')
      .execute();
  });

  afterAll(async () => {
    await postgresDatabaseService.getDataSource().dropDatabase();
    await postgresDatabaseService.destroyDatabaseConnection();
  });

  describe('insertOrGet', () => {
    it('should insert a new passkey', async () => {
      const dto = createPasskeyDtoBuilder().build();

      const result = await passkeysRepository.insertOrGet(dto);

      expect(result).toEqual({
        created: true,
        passkey: { ...dto, createdAt: expect.any(Date) },
      });
    });

    it('should keep the first record on conflict', async () => {
      const dto = createPasskeyDtoBuilder().build();
      await passkeysRepository.insertOrGet(dto);

      const result = await passkeysRepository.insertOrGet({
        ...dto,
        ...PASSKEY_VECTORS[1],
      });

      expect(result).toEqual({
        created: false,
        passkey: { ...dto, createdAt: expect.any(Date) },
      });
    });

    it('should report exactly one creation for concurrent inserts', async () => {
      const dto = createPasskeyDtoBuilder().build();

      const results = await Promise.all(
        Array.from({ length: 5 }, () => passkeysRepository.insertOrGet(dto)),
      );

      expect(results.filter((r) => r.created)).toHaveLength(1);
    });
  });

  describe('findOne', () => {
    it('should return null for an unknown passkey', async () => {
      await expect(
        passkeysRepository.findOne({ rpId: 'localhost', rawId: 'AQ' }),
      ).resolves.toBeNull();
    });

    it('should return a stored passkey', async () => {
      const dto = createPasskeyDtoBuilder().build();
      await passkeysRepository.insertOrGet(dto);

      await expect(
        passkeysRepository.findOne({ rpId: dto.rpId, rawId: dto.rawId }),
      ).resolves.toEqual({ ...dto, createdAt: expect.any(Date) });
    });
  });

  describe('findRawIdsBySigner', () => {
    it('should return every rawId of the passkey signer', async () => {
      const first = createPasskeyDtoBuilder().build();
      const second = createPasskeyDtoBuilder().build();
      const other = createPasskeyDtoBuilder(PASSKEY_VECTORS[1]).build();
      for (const dto of [first, second, other]) {
        await passkeysRepository.insertOrGet(dto);
      }

      const rawIds = await passkeysRepository.findRawIdsBySigner({
        rpId: 'localhost',
        signerAddress: first.signerAddress,
      });

      expect(rawIds.sort()).toEqual([first.rawId, second.rawId].sort());
    });

    it('should not return a record under another rpId', async () => {
      const dto = createPasskeyDtoBuilder().with('rpId', 'example.com').build();
      await passkeysRepository.insertOrGet(dto);

      await expect(
        passkeysRepository.findRawIdsBySigner({
          rpId: 'localhost',
          signerAddress: dto.signerAddress,
        }),
      ).resolves.toEqual([]);
    });

    it('should return an empty list when nothing is stored', async () => {
      await expect(
        passkeysRepository.findRawIdsBySigner({
          rpId: 'localhost',
          signerAddress: PASSKEY_VECTORS[0].signerAddress,
        }),
      ).resolves.toEqual([]);
    });

    it('should have an index on (rp_id, signer_address)', async () => {
      const indexes: Array<{ indexdef: string }> = await dataSource.query(
        `SELECT indexdef FROM pg_indexes WHERE tablename = 'passkeys'`,
      );

      expect(indexes).toContainEqual({
        indexdef: expect.stringContaining('(rp_id, signer_address)'),
      });
    });
  });
});
