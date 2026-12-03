import request from 'supertest';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'net';
import type { PrivateKeyAccount } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { TestAppProvider } from '@/__tests__/test-app.provider';
import { createTestModule } from '@/__tests__/testing-module';
import { checkGuardIsApplied } from '@/__tests__/util/check-guard';
import { IConfigurationService } from '@/config/configuration.service.interface';
import configuration from '@/config/entities/__tests__/configuration';
import { IJwtService } from '@/datasources/jwt/jwt.service.interface';
import { NetworkResponseError } from '@/datasources/network/entities/network.error.entity';
import type { NetworkRequest } from '@/datasources/network/entities/network.request.entity';
import type { INetworkService } from '@/datasources/network/network.service.interface';
import { NetworkService } from '@/datasources/network/network.service.interface';
import { pageBuilder } from '@/domain/entities/__tests__/page.builder';
import {
  type ILoggingService,
  LoggingService,
} from '@/logging/logging.interface';
import { authPayloadDtoBuilder } from '@/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import type { Chain } from '@/modules/chains/domain/entities/chain.entity';
import { chainBuilder } from '@/modules/chains/domain/entities/__tests__/chain.builder';
import { EstimationsController } from '@/modules/estimations/routes/estimations.controller';
import {
  messageBuilder,
  toJson as messageToJson,
} from '@/modules/messages/domain/entities/__tests__/message.builder';
import { privateQueueModeRecordBuilder } from '@/modules/private-queue/domain/entities/__tests__/private-queue-mode.builder';
import type { PrivateQueueMode } from '@/modules/private-queue/domain/entities/private-queue-mode.entity';
import {
  multisigTransactionBuilder,
  toJson as multisigToJson,
} from '@/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { safeBuilder } from '@/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '@/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '@/modules/safe/domain/entities/safe.entity';
import { SafesController } from '@/modules/safe/routes/safes.controller';
import { SafesV2Controller } from '@/modules/safe/routes/v2/safes.v2.controller';
import { rawify } from '@/validation/entities/raw.entity';

type SafeFixture = {
  safe: Safe;
  owner: PrivateKeyAccount;
  pending: MultisigTransaction;
  executed: MultisigTransaction;
  mode: PrivateQueueMode | null;
};

describe('Private queue - Safes Controller', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let networkService: jest.MockedObjectDeep<INetworkService>;
  let loggingService: jest.MockedObjectDeep<ILoggingService>;
  let jwtService: IJwtService;

  async function initApp(
    enforcement: 'off' | 'log' | 'enforce' = 'enforce',
  ): Promise<void> {
    const baseConfiguration = configuration();
    const testConfiguration = (): typeof baseConfiguration => ({
      ...baseConfiguration,
      mappings: {
        ...baseConfiguration.mappings,
        safe: { maxOverviews: 3 },
      },
      privateQueue: { enforcement },
    });
    const moduleFixture = await createTestModule({
      config: testConfiguration,
    });
    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    networkService = moduleFixture.get(NetworkService);
    loggingService = moduleFixture.get(LoggingService);
    jwtService = moduleFixture.get<IJwtService>(IJwtService);
    jest.spyOn(loggingService, 'info');

    app = await new TestAppProvider().provide(moduleFixture);
    await app.init();
  }

  beforeEach(async () => {
    jest.resetAllMocks();
    await initApp();
  });

  afterEach(async () => {
    await app.close();
  });

  function buildChain(features = ['PRIVATE_QUEUE']): Chain {
    return chainBuilder()
      .with('chainId', faker.string.numeric({ length: 6, exclude: ['0'] }))
      .with('features', features)
      .build();
  }

  function buildSafe(mode: PrivateQueueMode | null): SafeFixture {
    const owner = privateKeyToAccount(generatePrivateKey());
    const safe = safeBuilder()
      .with('owners', [owner.address])
      .with('threshold', 1)
      .with('nonce', faker.number.int({ min: 10, max: 100 }))
      .build();
    const executionDate = faker.date.past();
    const executed = multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('nonce', safe.nonce - 1)
      .with('isExecuted', true)
      .with('executionDate', executionDate)
      .with('modified', executionDate)
      .build();
    const pending = multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('nonce', safe.nonce + 2)
      .with('isExecuted', false)
      .with('executionDate', null)
      .with('modified', faker.date.recent())
      .with('confirmationsRequired', 1)
      .with('confirmations', [])
      .build();
    return { safe, owner, pending, executed, mode };
  }

  function notFound(url: string): Promise<never> {
    return Promise.reject(
      new NetworkResponseError(new URL(url), { status: 404 } as Response),
    );
  }

  function page(results: Array<unknown>): ReturnType<typeof rawify> {
    return rawify(
      pageBuilder()
        .with('count', results.length)
        .with('next', null)
        .with('previous', null)
        .with('results', results)
        .build(),
    );
  }

  function filterTransactions(
    fx: SafeFixture,
    params: NetworkRequest['params'],
  ): Array<MultisigTransaction> {
    const transactions = [fx.pending, fx.executed].filter((tx) => {
      if (
        typeof params?.executed === 'boolean' &&
        tx.isExecuted !== params.executed
      ) {
        return false;
      }
      return !(
        params?.nonce__gte !== undefined && tx.nonce < Number(params.nonce__gte)
      );
    });
    return params?.ordering === '-nonce'
      ? transactions.sort((a, b) => b.nonce - a.nonce)
      : transactions;
  }

  function mockNetwork(chain: Chain, safes: Array<SafeFixture>): void {
    const txService = chain.transactionService;
    networkService.get.mockImplementation(({ url, networkRequest }) => {
      if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
        return Promise.resolve({ status: 200, data: rawify(chain) });
      }
      if (url === `${txService}/api/v1/about/singletons/`) {
        return Promise.resolve({ status: 200, data: rawify([]) });
      }
      for (const fx of safes) {
        const safeUrl = `${txService}/api/v1/safes/${fx.safe.address}`;
        switch (url) {
          case safeUrl:
            return Promise.resolve({ status: 200, data: rawify(fx.safe) });
          case `${safeUrl}/private-queue/`:
            return fx.mode === null
              ? notFound(url)
              : Promise.resolve({
                  status: 200,
                  data: rawify(
                    privateQueueModeRecordBuilder()
                      .with('address', fx.safe.address)
                      .with('mode', fx.mode)
                      .build(),
                  ),
                });
          case `${txService}/api/v2/safes/${fx.safe.address}/multisig-transactions/`:
            return Promise.resolve({
              status: 200,
              data: page(
                filterTransactions(fx, networkRequest?.params).map(
                  multisigToJson,
                ),
              ),
            });
          case `${safeUrl}/messages/`:
            return Promise.resolve({
              status: 200,
              data: page([
                messageToJson(
                  messageBuilder().with('safe', fx.safe.address).build(),
                ),
              ]),
            });
          case `${safeUrl}/balances/`:
            return Promise.resolve({ status: 200, data: rawify([]) });
          case `${safeUrl}/module-transactions/`:
          case `${safeUrl}/transfers/`:
            return Promise.resolve({ status: 200, data: page([]) });
        }
      }
      return notFound(url);
    });
    networkService.post.mockImplementation(({ url }) => {
      const fx = safes.find((fx) => {
        return (
          url ===
          `${txService}/api/v1/safes/${fx.safe.address}/multisig-transactions/estimations/`
        );
      });
      return fx
        ? Promise.resolve({ status: 200, data: rawify({ safeTxGas: '0' }) })
        : notFound(url);
    });
  }

  function ownerCookie(fx: SafeFixture): string {
    const accessToken = jwtService.sign(
      authPayloadDtoBuilder()
        .with('chain_id', faker.string.numeric({ length: 7 }))
        .with('signer_address', fx.owner.address)
        .build(),
    );
    return `access_token=${accessToken}`;
  }

  function toSeconds(date: Date | null): string | null {
    return date ? Math.floor(date.getTime() / 1000).toString() : null;
  }

  function estimationsPath(chain: Chain, fx: SafeFixture): string {
    return `/v2/chains/${chain.chainId}/safes/${fx.safe.address}/multisig-transactions/estimations`;
  }

  const estimationDto = {
    to: faker.finance.ethereumAddress(),
    value: '0',
    data: '0x',
    operation: 0,
  };

  function overviewPath(
    version: 'v1' | 'v2',
    chain: Chain,
    safes: Array<SafeFixture>,
  ): string {
    const caip10 = safes
      .map((fx) => `${chain.chainId}:${fx.safe.address}`)
      .join(',');
    return `/${version}/safes?currency=USD&safes=${caip10}&wallet_address=${safes[0].owner.address}`;
  }

  it('applies the AnonymousFallbackAuthGuard to the routes with queue signals', () => {
    [
      SafesController.prototype.getSafe,
      SafesController.prototype.getNonces,
      SafesController.prototype.getSafeOverview,
      SafesV2Controller.prototype.getSafeOverview,
      EstimationsController.prototype.getEstimation,
    ].forEach((fn) => checkGuardIsApplied(AnonymousFallbackAuthGuard, fn));
  });

  describe('Safe info', () => {
    it.each(['links', 'shared'] as const)(
      'txQueuedTag equals txHistoryTag for anonymous (%s)',
      async (mode) => {
        const chain = buildChain();
        const fx = buildSafe(mode);
        mockNetwork(chain, [fx]);

        await request(app.getHttpServer())
          .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}`)
          .expect(200)
          .expect('Cache-Control', 'private, no-store')
          .expect('Vary', /Cookie/)
          .expect(({ body }) => {
            expect(body.txHistoryTag).toBe(toSeconds(fx.executed.modified));
            expect(body.txQueuedTag).toBe(body.txHistoryTag);
            expect(body.messagesTag).toBeNull();
          });
      },
    );

    it('txQueuedTag is the queue tag for the owner session', async () => {
      const chain = buildChain();
      const fx = buildSafe('shared');
      mockNetwork(chain, [fx]);

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}`)
        .set('Cookie', [ownerCookie(fx)])
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ body }) => {
          expect(body.txQueuedTag).toBe(toSeconds(fx.pending.modified));
          expect(body.messagesTag).not.toBeNull();
        });
    });
  });

  describe('recommendedNonce equals safe nonce for anonymous (nonces, estimations)', () => {
    it.each(['links', 'shared'] as const)('%s', async (mode) => {
      const chain = buildChain();
      const fx = buildSafe(mode);
      mockNetwork(chain, [fx]);

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}/nonces`)
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect({
          currentNonce: fx.safe.nonce,
          recommendedNonce: fx.safe.nonce,
        });
      await request(app.getHttpServer())
        .post(estimationsPath(chain, fx))
        .send(estimationDto)
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect({
          currentNonce: fx.safe.nonce,
          recommendedNonce: fx.safe.nonce,
          safeTxGas: '0',
        });

      // The queue of the Safe is not read at all
      expect(
        networkService.get.mock.calls.some(([args]) => {
          return args.url.endsWith('/multisig-transactions/');
        }),
      ).toBe(false);
    });

    it('recommendedNonce follows the queue for the owner session', async () => {
      const chain = buildChain();
      const fx = buildSafe('shared');
      mockNetwork(chain, [fx]);
      const expected = {
        currentNonce: fx.safe.nonce,
        recommendedNonce: fx.pending.nonce + 1,
      };

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}/nonces`)
        .set('Cookie', [ownerCookie(fx)])
        .expect(200)
        .expect(expected);
      await request(app.getHttpServer())
        .post(estimationsPath(chain, fx))
        .set('Cookie', [ownerCookie(fx)])
        .send(estimationDto)
        .expect(200)
        .expect({ ...expected, safeTxGas: '0' });
    });
  });

  describe('queued 0 and awaitingConfirmation null for anonymous in v1/v2 safes', () => {
    it.each(['v1', 'v2'] as const)('%s', async (version) => {
      const chain = buildChain();
      const fx = buildSafe('shared');
      mockNetwork(chain, [fx]);

      await request(app.getHttpServer())
        .get(overviewPath(version, chain, [fx]))
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ body }) => {
          expect(body).toHaveLength(1);
          expect(body[0]).toMatchObject({
            queued: 0,
            awaitingConfirmation: null,
          });
        });
    });

    it.each(['v1', 'v2'] as const)(
      'canRead is computed per Safe (%s)',
      async (version) => {
        const chain = buildChain();
        const owned = buildSafe('shared');
        const notOwned = buildSafe('links');
        const publicSafe = buildSafe('off');
        mockNetwork(chain, [owned, notOwned, publicSafe]);

        await request(app.getHttpServer())
          .get(overviewPath(version, chain, [owned, notOwned, publicSafe]))
          .set('Cookie', [ownerCookie(owned)])
          .expect(200)
          .expect(({ body }) => {
            const overviews: Array<{ address: { value: string } }> = body;
            const bySafe = (fx: SafeFixture): unknown => {
              return overviews.find((overview) => {
                return overview.address.value === fx.safe.address;
              });
            };
            expect(bySafe(owned)).toMatchObject({
              queued: 1,
              awaitingConfirmation: 1,
            });
            expect(bySafe(notOwned)).toMatchObject({
              queued: 0,
              awaitingConfirmation: null,
            });
            expect(bySafe(publicSafe)).toMatchObject({
              queued: 1,
              awaitingConfirmation: 1,
            });
          });
      },
    );
  });

  it.each([
    ['without the chain feature', [], null],
    ['in mode off', ['PRIVATE_QUEUE'], 'off' as const],
  ])('public Safe unchanged (%s)', async (_, features, mode) => {
    const chain = buildChain(features);
    const fx = buildSafe(mode);
    mockNetwork(chain, [fx]);

    await request(app.getHttpServer())
      .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}`)
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect(({ body }) => {
        expect(body.txQueuedTag).toBe(toSeconds(fx.pending.modified));
      });
    await request(app.getHttpServer())
      .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}/nonces`)
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect({
        currentNonce: fx.safe.nonce,
        recommendedNonce: fx.pending.nonce + 1,
      });
    for (const version of ['v1', 'v2'] as const) {
      await request(app.getHttpServer())
        .get(overviewPath(version, chain, [fx]))
        .expect(200)
        .expect('Cache-Control', 'no-cache')
        .expect(({ body }) => {
          expect(body[0]).toMatchObject({
            queued: 1,
            awaitingConfirmation: 1,
          });
        });
    }

    if (mode === null) {
      expect(
        networkService.get.mock.calls.some(([args]) => {
          return args.url.endsWith('/private-queue/');
        }),
      ).toBe(false);
    }
  });

  it('log mode hides nothing and logs what would be hidden', async () => {
    await app.close();
    await initApp('log');
    const chain = buildChain();
    const fx = buildSafe('shared');
    mockNetwork(chain, [fx]);

    await request(app.getHttpServer())
      .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}`)
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect(({ body }) => {
        expect(body.txQueuedTag).toBe(toSeconds(fx.pending.modified));
      });
    await request(app.getHttpServer())
      .get(`/v1/chains/${chain.chainId}/safes/${fx.safe.address}/nonces`)
      .expect(200)
      .expect({
        currentNonce: fx.safe.nonce,
        recommendedNonce: fx.pending.nonce + 1,
      });
    await request(app.getHttpServer())
      .get(overviewPath('v1', chain, [fx]))
      .expect(200)
      .expect(({ body }) => {
        expect(body[0]).toMatchObject({ queued: 1 });
      });

    const wouldHide = (route: string, count: number): object => ({
      type: 'private_queue_would_hide',
      chainId: chain.chainId,
      safe: fx.safe.address,
      route,
      count,
    });
    expect(loggingService.info).toHaveBeenCalledWith(
      wouldHide('safes/:safeAddress', 1),
    );
    expect(loggingService.info).toHaveBeenCalledWith(
      wouldHide(
        'safes/:safeAddress/nonces',
        fx.pending.nonce + 1 - fx.safe.nonce,
      ),
    );
    expect(loggingService.info).toHaveBeenCalledWith(wouldHide('safes', 1));
  });
});
