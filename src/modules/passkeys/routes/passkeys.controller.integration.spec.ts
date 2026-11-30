import type { Server } from 'http';
import { faker } from '@faker-js/faker';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { TestAppProvider } from '@/__tests__/test-app.provider';
import { createTestModule } from '@/__tests__/testing-module';
import configuration from '@/config/entities/__tests__/configuration';
import { PostgresDatabaseService } from '@/datasources/db/v2/postgres-database.service';
import { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';
import {
  createPasskeyDtoBuilder,
  PASSKEY_VECTORS,
} from '@/modules/passkeys/routes/entities/__tests__/create-passkey.dto.builder';

describe('PasskeysController (integration)', () => {
  let app: INestApplication<Server>;
  let postgresDatabaseService: PostgresDatabaseService;
  const rawIds: Array<string> = [];

  function build(
    vector?: (typeof PASSKEY_VECTORS)[number],
  ): ReturnType<ReturnType<typeof createPasskeyDtoBuilder>['build']> {
    const dto = createPasskeyDtoBuilder(vector).build();
    rawIds.push(dto.rawId);
    return dto;
  }

  beforeAll(async () => {
    const defaultConfiguration = configuration();
    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      features: { ...defaultConfiguration.features, passkeys: true },
    });
    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
    });
    postgresDatabaseService = moduleFixture.get(PostgresDatabaseService);
    app = await new TestAppProvider().provide(moduleFixture);
    await app.init();
  });

  afterAll(async () => {
    const repository = await postgresDatabaseService.getRepository(Passkey);
    for (const rawId of rawIds) {
      await repository.delete({ rpId: 'localhost', rawId });
    }
    await app.close();
  });

  describe('POST /v1/passkeys', () => {
    it('should insert (201), replay (200) and conflict (409)', async () => {
      const dto = build();

      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send(dto)
        .expect(201)
        .expect(({ body }) =>
          expect(body).toEqual({ ...dto, createdAt: expect.any(String) }),
        );

      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send({ ...dto, x: dto.x.toUpperCase().replace('0X', '0x') })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toEqual({ ...dto, createdAt: expect.any(String) }),
        );

      const other = PASSKEY_VECTORS[1];
      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send({ ...dto, ...other })
        .expect(409);
    });

    it('should return 400 for an invalid curve point', async () => {
      const dto = build();
      const y = `0x${(BigInt(dto.y) + 1n).toString(16).padStart(64, '0')}`;

      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send({ ...dto, y })
        .expect(400);
    });

    it('should return 400 for wrong verifiers', async () => {
      const dto = build();

      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send({
          ...dto,
          verifiers: '0x100c2b78104907f722dabac4c69f826a522b2754de5',
        })
        .expect(400);
    });

    it('should return 400 if signerAddress does not match getSigner', async () => {
      const dto = build();

      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send({ ...dto, signerAddress: PASSKEY_VECTORS[1].signerAddress })
        .expect(400);
    });

    it('should return 400 for an rpId that is not allowed', async () => {
      const dto = build();

      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send({ ...dto, rpId: 'evil.com' })
        .expect(400);
    });
  });

  describe('GET /v1/passkeys/:rpId/:rawId', () => {
    it('should return 404 for an unknown passkey', async () => {
      const dto = build();

      await request(app.getHttpServer())
        .get(`/v1/passkeys/${dto.rpId}/${dto.rawId}`)
        .expect(404);
    });

    it('should return 200 for a known passkey', async () => {
      const dto = build(PASSKEY_VECTORS[1]);
      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send(dto)
        .expect(201);

      await request(app.getHttpServer())
        .get(`/v1/passkeys/${dto.rpId}/${dto.rawId}`)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toEqual({ ...dto, createdAt: expect.any(String) }),
        );
    });

    it('should return 400 for a non-canonical rawId', async () => {
      await request(app.getHttpServer())
        .get('/v1/passkeys/localhost/AR')
        .expect(400);
    });
  });

  describe('GET /v1/passkeys/:rpId/by-signer/:signerAddress', () => {
    // Other tests share the signer addresses of the vectors, so only membership is checked.
    it('should return 200 with every rawId of the passkey signer', async () => {
      const first = build();
      const second = build();
      const other = build(PASSKEY_VECTORS[1]);
      for (const dto of [first, second, other]) {
        await request(app.getHttpServer())
          .post('/v1/passkeys')
          .send(dto)
          .expect(201);
      }

      await request(app.getHttpServer())
        .get(`/v1/passkeys/localhost/by-signer/${first.signerAddress}`)
        .expect(200)
        .expect(({ body }) => {
          expect(body.rawIds).toEqual(
            expect.arrayContaining([first.rawId, second.rawId]),
          );
          expect(body.rawIds).not.toContain(other.rawId);
        });
    });

    it('should find a record stored checksummed by a lowercase address', async () => {
      const dto = build();
      await request(app.getHttpServer())
        .post('/v1/passkeys')
        .send(dto)
        .expect(201);

      await request(app.getHttpServer())
        .get(
          `/v1/passkeys/localhost/by-signer/${dto.signerAddress.toLowerCase()}`,
        )
        .expect(200)
        .expect(({ body }) => expect(body.rawIds).toContain(dto.rawId));
    });

    it('should return 200 with an empty list when nothing is stored', async () => {
      await request(app.getHttpServer())
        .get(
          `/v1/passkeys/localhost/by-signer/${faker.finance.ethereumAddress()}`,
        )
        .expect(200)
        .expect({ rawIds: [] });
    });

    it('should return 400 for a value that is not an address', async () => {
      await request(app.getHttpServer())
        .get('/v1/passkeys/localhost/by-signer/0x1234')
        .expect(400);
    });

    it('should return 400 for an rpId that is not allowed', async () => {
      await request(app.getHttpServer())
        .get(
          `/v1/passkeys/evil.com/by-signer/${PASSKEY_VECTORS[0].signerAddress}`,
        )
        .expect(400)
        .expect(({ body }) => expect(body.message).toBe('Unsupported rpId'));
    });
  });
});
