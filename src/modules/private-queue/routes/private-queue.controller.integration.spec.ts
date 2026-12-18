import request from 'supertest';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'net';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { PrivateKeyAccount } from 'viem';
import { TestAppProvider } from '@/__tests__/test-app.provider';
import { createTestModule } from '@/__tests__/testing-module';
import { checkGuardIsApplied } from '@/__tests__/util/check-guard';
import { IConfigurationService } from '@/config/configuration.service.interface';
import { IJwtService } from '@/datasources/jwt/jwt.service.interface';
import type { INetworkService } from '@/datasources/network/network.service.interface';
import { NetworkService } from '@/datasources/network/network.service.interface';
import { NetworkResponseError } from '@/datasources/network/entities/network.error.entity';
import { authPayloadDtoBuilder } from '@/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import type { Chain } from '@/modules/chains/domain/entities/chain.entity';
import { chainBuilder } from '@/modules/chains/domain/entities/__tests__/chain.builder';
import { privateQueueModeRecordBuilder } from '@/modules/private-queue/domain/entities/__tests__/private-queue-mode.builder';
import type {
  PrivateQueueMode,
  PrivateQueueModeRecord,
} from '@/modules/private-queue/domain/entities/private-queue-mode.entity';
import { getPrivateQueueModeTypedData } from '@/modules/private-queue/domain/private-queue-signature.helper';
import { PrivateQueueController } from '@/modules/private-queue/routes/private-queue.controller';
import type { Safe } from '@/modules/safe/domain/entities/safe.entity';
import { safeBuilder } from '@/modules/safe/domain/entities/__tests__/safe.builder';
import { rawify } from '@/validation/entities/raw.entity';

describe('PrivateQueueController', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let networkService: jest.MockedObjectDeep<INetworkService>;
  let jwtService: IJwtService;

  const now = (): number => Math.floor(Date.now() / 1_000);

  beforeEach(async () => {
    jest.resetAllMocks();

    const moduleFixture = await createTestModule();
    safeConfigUrl = moduleFixture
      .get<IConfigurationService>(IConfigurationService)
      .getOrThrow('safeConfig.baseUri');
    networkService = moduleFixture.get(NetworkService);
    jwtService = moduleFixture.get<IJwtService>(IJwtService);

    app = await new TestAppProvider().provide(moduleFixture);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function privateQueueUrl(chain: Chain, safe: Safe): string {
    return `${chain.transactionService}/api/v1/safes/${safe.address}/private-queue/`;
  }

  function mockGets(args: {
    chain: Chain;
    safe: Safe;
    record?: PrivateQueueModeRecord;
  }): void {
    networkService.get.mockImplementation(({ url }) => {
      if (url === `${safeConfigUrl}/api/v1/chains/${args.chain.chainId}`) {
        return Promise.resolve({ status: 200, data: rawify(args.chain) });
      }
      if (
        url ===
        `${args.chain.transactionService}/api/v1/safes/${args.safe.address}`
      ) {
        return Promise.resolve({ status: 200, data: rawify(args.safe) });
      }
      if (args.record && url === privateQueueUrl(args.chain, args.safe)) {
        return Promise.resolve({ status: 200, data: rawify(args.record) });
      }
      return Promise.reject(`No matching rule for url: ${url}`);
    });
  }

  async function sign(args: {
    account: PrivateKeyAccount;
    chain: Chain;
    safe: Safe;
    mode: PrivateQueueMode;
    timestamp: number;
  }): Promise<`0x${string}`> {
    return args.account.signTypedData(
      getPrivateQueueModeTypedData({
        chainId: args.chain.chainId,
        safe: args.safe.address,
        mode: args.mode,
        timestamp: args.timestamp,
      }),
    );
  }

  function setup(features: Array<string> = ['PRIVATE_QUEUE']): {
    chain: Chain;
    safe: Safe;
    owner: PrivateKeyAccount;
  } {
    const owner = privateKeyToAccount(generatePrivateKey());
    const chain = chainBuilder()
      .with('chainId', faker.number.int({ min: 1, max: 100_000 }).toString())
      .with('features', features)
      .build();
    const safe = safeBuilder().with('owners', [owner.address]).build();
    return { chain, safe, owner };
  }

  it('applies the AnonymousFallbackAuthGuard to every endpoint', () => {
    [
      PrivateQueueController.prototype.getStatus,
      PrivateQueueController.prototype.setMode,
    ].forEach((fn) => checkGuardIsApplied(AnonymousFallbackAuthGuard, fn));
  });

  describe('GET', () => {
    it('GET returns off and available false without chain feature', async () => {
      const { chain, safe, owner } = setup([]);
      const accessToken = jwtService.sign(
        authPayloadDtoBuilder()
          .with('chain_id', chain.chainId)
          .with('signer_address', owner.address)
          .build(),
      );
      mockGets({ chain, safe });

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect('Vary', /Cookie/)
        .expect({ mode: 'off', available: false, canRead: false });

      expect(networkService.get).not.toHaveBeenCalledWith(
        expect.objectContaining({ url: privateQueueUrl(chain, safe) }),
      );
    });

    it('GET returns the mode and canRead for an owner session from another chain', async () => {
      const { chain, safe, owner } = setup();
      const record = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', 'shared')
        .build();
      const accessToken = jwtService.sign(
        authPayloadDtoBuilder()
          .with(
            'chain_id',
            faker.string.numeric({ length: 7, exclude: [chain.chainId] }),
          )
          .with('signer_address', owner.address)
          .build(),
      );
      mockGets({ chain, safe, record });

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect({ mode: 'shared', available: true, canRead: true });
    });

    it('GET returns canRead false for an anonymous caller', async () => {
      const { chain, safe } = setup();
      const record = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', 'links')
        .build();
      mockGets({ chain, safe, record });

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .expect(200)
        .expect({ mode: 'links', available: true, canRead: false });
    });
  });

  describe('PUT', () => {
    it.each([
      ['PUT shared by owner', 'shared' as const],
      ['PUT links by owner', 'links' as const],
      ['PUT off by owner', 'off' as const],
    ])('%s', async (_, mode) => {
      const { chain, safe, owner } = setup();
      const timestamp = now();
      const stored = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('timestamp', timestamp - 100)
        .build();
      const updated = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', mode)
        .with('updatedBy', owner.address)
        .with('timestamp', timestamp)
        .build();
      const signature = await sign({
        account: owner,
        chain,
        safe,
        mode,
        timestamp,
      });
      const accessToken = jwtService.sign(
        authPayloadDtoBuilder()
          .with('chain_id', chain.chainId)
          .with('signer_address', owner.address)
          .build(),
      );
      mockGets({ chain, safe, record: stored });
      networkService.put.mockImplementation(({ url }) =>
        url === privateQueueUrl(chain, safe)
          ? Promise.resolve({ status: 200, data: rawify(updated) })
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .put(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ mode, timestamp, signature })
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect('Vary', /Cookie/)
        .expect({ mode, available: true, canRead: true });

      expect(networkService.put).toHaveBeenCalledTimes(1);
      expect(networkService.put).toHaveBeenCalledWith({
        url: privateQueueUrl(chain, safe),
        data: { mode, updatedBy: owner.address, timestamp, signature },
      });
    });

    it('PUT clears the cached mode', async () => {
      const { chain, safe, owner } = setup();
      const timestamp = now();
      const stored = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', 'off')
        .with('timestamp', timestamp - 100)
        .build();
      const updated = { ...stored, mode: 'shared' as const, timestamp };
      const signature = await sign({
        account: owner,
        chain,
        safe,
        mode: 'shared',
        timestamp,
      });
      let current = stored;
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ status: 200, data: rawify(chain) });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}`
        ) {
          return Promise.resolve({ status: 200, data: rawify(safe) });
        }
        if (url === privateQueueUrl(chain, safe)) {
          return Promise.resolve({ status: 200, data: rawify(current) });
        }
        return Promise.reject(`No matching rule for url: ${url}`);
      });
      networkService.put.mockImplementation(() => {
        current = updated;
        return Promise.resolve({ status: 200, data: rawify(updated) });
      });

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .expect({ mode: 'off', available: true, canRead: false });
      await request(app.getHttpServer())
        .put(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .send({ mode: 'shared', timestamp, signature })
        .expect(200);
      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .expect({ mode: 'shared', available: true, canRead: false });
    });

    it('PUT 404 without chain feature', async () => {
      const { chain, safe, owner } = setup([]);
      const timestamp = now();
      const signature = await sign({
        account: owner,
        chain,
        safe,
        mode: 'shared',
        timestamp,
      });
      mockGets({ chain, safe });

      await request(app.getHttpServer())
        .put(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .send({ mode: 'shared', timestamp, signature })
        .expect(404)
        .expect('Cache-Control', 'private, no-store');

      expect(networkService.put).not.toHaveBeenCalled();
    });

    it('PUT 401 for non-owner or bad signature', async () => {
      const { chain, safe, owner } = setup();
      const nonOwner = privateKeyToAccount(generatePrivateKey());
      const timestamp = now();
      const stored = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('timestamp', timestamp - 100)
        .build();
      mockGets({ chain, safe, record: stored });
      const url = `/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`;

      const nonOwnerSignature = await sign({
        account: nonOwner,
        chain,
        safe,
        mode: 'shared',
        timestamp,
      });
      await request(app.getHttpServer())
        .put(url)
        .send({ mode: 'shared', timestamp, signature: nonOwnerSignature })
        .expect(401);

      // Signed for another mode: recovers to an address that is not an owner
      const otherModeSignature = await sign({
        account: owner,
        chain,
        safe,
        mode: 'links',
        timestamp,
      });
      await request(app.getHttpServer())
        .put(url)
        .send({ mode: 'shared', timestamp, signature: otherModeSignature })
        .expect(401);

      // Not an ECDSA signature
      await request(app.getHttpServer())
        .put(url)
        .send({
          mode: 'shared',
          timestamp,
          signature: faker.string.hexadecimal({ length: 260 }),
        })
        .expect(401);

      expect(networkService.put).not.toHaveBeenCalled();
    });

    it('PUT 409 for stale timestamp', async () => {
      const { chain, safe, owner } = setup();
      const timestamp = now();
      const stored = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('timestamp', timestamp)
        .build();
      const signature = await sign({
        account: owner,
        chain,
        safe,
        mode: 'shared',
        timestamp,
      });
      mockGets({ chain, safe, record: stored });

      await request(app.getHttpServer())
        .put(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .send({ mode: 'shared', timestamp, signature })
        .expect(409);

      expect(networkService.put).not.toHaveBeenCalled();
    });

    it('PUT 409 when the Transaction Service rejects the timestamp', async () => {
      const { chain, safe, owner } = setup();
      const timestamp = now();
      const stored = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('timestamp', timestamp - 100)
        .build();
      const signature = await sign({
        account: owner,
        chain,
        safe,
        mode: 'shared',
        timestamp,
      });
      mockGets({ chain, safe, record: stored });
      networkService.put.mockRejectedValue(
        new NetworkResponseError(
          new URL(privateQueueUrl(chain, safe)),
          { status: 409 } as Response,
          { detail: 'Stale timestamp' },
        ),
      );

      await request(app.getHttpServer())
        .put(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .send({ mode: 'shared', timestamp, signature })
        .expect(409);
    });

    it('PUT 401 when timestamp is older than 600 s', async () => {
      const { chain, safe, owner } = setup();
      const timestamp = now() - 601;
      const stored = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('timestamp', timestamp - 100)
        .build();
      const signature = await sign({
        account: owner,
        chain,
        safe,
        mode: 'shared',
        timestamp,
      });
      mockGets({ chain, safe, record: stored });

      await request(app.getHttpServer())
        .put(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .send({ mode: 'shared', timestamp, signature })
        .expect(401);

      expect(networkService.put).not.toHaveBeenCalled();
    });

    it('PUT 422 for an invalid body', async () => {
      const { chain, safe } = setup();
      mockGets({ chain, safe });

      await request(app.getHttpServer())
        .put(`/v1/chains/${chain.chainId}/safes/${safe.address}/private-queue`)
        .send({ mode: 'public', timestamp: now(), signature: '0x' })
        .expect(422);

      expect(networkService.put).not.toHaveBeenCalled();
    });
  });
});
