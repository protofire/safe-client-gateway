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
import { SignatureType } from '@/domain/common/entities/signature-type.entity';
import { pageBuilder } from '@/domain/entities/__tests__/page.builder';
import {
  type ILoggingService,
  LoggingService,
} from '@/logging/logging.interface';
import { authPayloadDtoBuilder } from '@/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import type { Chain } from '@/modules/chains/domain/entities/chain.entity';
import { chainBuilder } from '@/modules/chains/domain/entities/__tests__/chain.builder';
import { privateQueueModeRecordBuilder } from '@/modules/private-queue/domain/entities/__tests__/private-queue-mode.builder';
import type { PrivateQueueMode } from '@/modules/private-queue/domain/entities/private-queue-mode.entity';
import {
  multisigTransactionBuilder,
  toJson as multisigToJson,
} from '@/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { safeBuilder } from '@/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '@/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '@/modules/safe/domain/entities/operation.entity';
import type { Safe } from '@/modules/safe/domain/entities/safe.entity';
import { proposeTransactionDtoBuilder } from '@/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import { TransactionsController } from '@/modules/transactions/routes/transactions.controller';
import { NULL_ADDRESS } from '@/routes/common/constants';
import { rawify } from '@/validation/entities/raw.entity';

type Fixture = {
  chain: Chain;
  safe: Safe;
  owner: PrivateKeyAccount;
  pending: MultisigTransaction;
  executed: MultisigTransaction;
  staleRejection: MultisigTransaction;
};

describe('Private queue - Transactions Controller', () => {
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
      features: {
        ...baseConfiguration.features,
        ethSign: true,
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

  async function buildFixture(features = ['PRIVATE_QUEUE']): Promise<Fixture> {
    const owner = privateKeyToAccount(generatePrivateKey());
    const chain = chainBuilder()
      .with('chainId', faker.string.numeric({ length: 6, exclude: ['0'] }))
      .with('features', features)
      .build();
    const safe = safeBuilder()
      .with('owners', [owner.address])
      .with('threshold', 1)
      .with('nonce', faker.number.int({ min: 10, max: 100 }))
      .build();
    const buildTransaction = (args: {
      nonce: number;
      isExecuted: boolean;
      to?: `0x${string}`;
      value?: string;
    }): Promise<MultisigTransaction> => {
      return multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', args.nonce)
        .with('isExecuted', args.isExecuted)
        .with('isSuccessful', args.isExecuted ? true : null)
        .with('executionDate', args.isExecuted ? faker.date.recent() : null)
        .with('operation', Operation.CALL)
        .with('gasToken', NULL_ADDRESS)
        .with('trusted', true)
        .with('origin', null)
        .with('to', args.to ?? safe.owners[0])
        .with('value', args.value ?? faker.string.numeric())
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [owner],
          signatureType: SignatureType.Eoa,
        });
    };
    const pending = await buildTransaction({
      nonce: safe.nonce,
      isExecuted: false,
    });
    const executed = await buildTransaction({
      nonce: safe.nonce - 1,
      isExecuted: true,
    });
    // A rejection of the executed transaction that was never executed
    const staleRejection = await buildTransaction({
      nonce: executed.nonce,
      isExecuted: false,
      to: safe.address,
      value: '0',
    });
    return { chain, safe, owner, pending, executed, staleRejection };
  }

  function txServiceUrl(fx: Fixture, path: string): string {
    return `${fx.chain.transactionService}${path}`;
  }

  function multisigTransactionsUrl(fx: Fixture): string {
    return txServiceUrl(
      fx,
      `/api/v2/safes/${fx.safe.address}/multisig-transactions/`,
    );
  }

  function privateQueueUrl(fx: Fixture): string {
    return txServiceUrl(fx, `/api/v1/safes/${fx.safe.address}/private-queue/`);
  }

  function notFound(url: string): Promise<never> {
    return Promise.reject(
      new NetworkResponseError(new URL(url), { status: 404 } as Response),
    );
  }

  function filterTransactions(
    transactions: Array<MultisigTransaction>,
    params: NetworkRequest['params'],
  ): Array<MultisigTransaction> {
    return transactions.filter((tx) => {
      if (
        typeof params?.executed === 'boolean' &&
        tx.isExecuted !== params.executed
      ) {
        return false;
      }
      if (params?.nonce !== undefined && String(tx.nonce) !== params.nonce) {
        return false;
      }
      if (
        params?.nonce__gte !== undefined &&
        tx.nonce < Number(params.nonce__gte)
      ) {
        return false;
      }
      return true;
    });
  }

  function mockNetwork(fx: Fixture, mode: PrivateQueueMode | null): void {
    const transactions = [fx.pending, fx.executed, fx.staleRejection];
    const record = privateQueueModeRecordBuilder()
      .with('address', fx.safe.address)
      .with('mode', mode ?? 'off')
      .build();
    networkService.get.mockImplementation(({ url, networkRequest }) => {
      if (url === `${safeConfigUrl}/api/v1/chains/${fx.chain.chainId}`) {
        return Promise.resolve({ status: 200, data: rawify(fx.chain) });
      }
      if (url === txServiceUrl(fx, `/api/v1/safes/${fx.safe.address}`)) {
        return Promise.resolve({ status: 200, data: rawify(fx.safe) });
      }
      if (url === privateQueueUrl(fx) && mode !== null) {
        return Promise.resolve({ status: 200, data: rawify(record) });
      }
      if (url === multisigTransactionsUrl(fx)) {
        const results = filterTransactions(
          transactions,
          networkRequest?.params,
        );
        return Promise.resolve({
          status: 200,
          data: rawify(
            pageBuilder()
              .with('count', results.length)
              .with('next', null)
              .with('previous', null)
              .with('results', results.map(multisigToJson))
              .build(),
          ),
        });
      }
      if (
        url ===
        txServiceUrl(fx, `/api/v2/safes/${fx.safe.address}/all-transactions/`)
      ) {
        return Promise.resolve({
          status: 200,
          data: rawify(
            pageBuilder()
              .with('count', 1)
              .with('next', null)
              .with('previous', null)
              .with('results', [multisigToJson(fx.executed)])
              .build(),
          ),
        });
      }
      const transaction = transactions.find((tx) => {
        return (
          url ===
          txServiceUrl(fx, `/api/v2/multisig-transactions/${tx.safeTxHash}/`)
        );
      });
      if (transaction) {
        return Promise.resolve({
          status: 200,
          data: rawify(multisigToJson(transaction)),
        });
      }
      if (url === `${safeConfigUrl}/api/v1/safe-apps/`) {
        return Promise.resolve({ status: 200, data: rawify([]) });
      }
      return notFound(url);
    });
    networkService.post.mockImplementation(({ url }) => {
      if (
        url === multisigTransactionsUrl(fx) ||
        url ===
          txServiceUrl(
            fx,
            `/api/v1/multisig-transactions/${fx.pending.safeTxHash}/confirmations/`,
          )
      ) {
        return Promise.resolve({ status: 201, data: rawify({}) });
      }
      return notFound(url);
    });
    networkService.delete.mockResolvedValue({
      status: 204,
      data: rawify({}),
    });
  }

  function ownerCookie(fx: Fixture): string {
    const accessToken = jwtService.sign(
      authPayloadDtoBuilder()
        .with(
          'chain_id',
          faker.string.numeric({ length: 7, exclude: [fx.chain.chainId] }),
        )
        .with('signer_address', fx.owner.address)
        .build(),
    );
    return `access_token=${accessToken}`;
  }

  function proposeDto(fx: Fixture): object {
    const tx = fx.pending;
    return proposeTransactionDtoBuilder()
      .with('to', tx.to)
      .with('value', tx.value)
      .with('data', tx.data)
      .with('nonce', tx.nonce.toString())
      .with('operation', tx.operation)
      .with('safeTxGas', tx.safeTxGas!.toString())
      .with('baseGas', tx.baseGas!.toString())
      .with('gasPrice', tx.gasPrice!)
      .with('gasToken', tx.gasToken!)
      .with('refundReceiver', tx.refundReceiver)
      .with('safeTxHash', tx.safeTxHash)
      .with('sender', tx.confirmations![0].owner)
      .with('signature', tx.confirmations![0].signature)
      .with('origin', null)
      .build();
  }

  function queuedPath(fx: Fixture): string {
    return `/v1/chains/${fx.chain.chainId}/safes/${fx.safe.address}/transactions/queued`;
  }

  function detailsPath(fx: Fixture, id: string): string {
    return `/v1/chains/${fx.chain.chainId}/transactions/${id}`;
  }

  function multisigId(safe: string, tx: MultisigTransaction): string {
    return `multisig_${safe}_${tx.safeTxHash}`;
  }

  function wasCalledWithUrl(
    mock: jest.MockedFunction<INetworkService['get']>,
    url: string,
  ): boolean {
    return mock.mock.calls.some(([args]) => args.url === url);
  }

  it('applies the AnonymousFallbackAuthGuard to the gated routes', () => {
    [
      TransactionsController.prototype.getTransactionById,
      TransactionsController.prototype.getDomainMultisigTransactionBySafeTxHash,
      TransactionsController.prototype.getDomainMultisigTransactions,
      TransactionsController.prototype.getMultisigTransactions,
      TransactionsController.prototype.deleteTransaction,
      TransactionsController.prototype.addConfirmation,
      TransactionsController.prototype.getTransactionQueue,
      TransactionsController.prototype.getTransactionsHistory,
      TransactionsController.prototype.proposeTransaction,
    ].forEach((fn) => checkGuardIsApplied(AnonymousFallbackAuthGuard, fn));
  });

  describe('queued', () => {
    it('queued is empty for anonymous', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(queuedPath(fx))
        .expect(200)
        .expect({ count: 0, next: null, previous: null, results: [] });

      expect(
        wasCalledWithUrl(networkService.get, multisigTransactionsUrl(fx)),
      ).toBe(false);
    });

    it('queued is full for owner session from another chain', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(queuedPath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200)
        .expect(({ body }) => {
          expect(JSON.stringify(body)).toContain(fx.pending.safeTxHash);
        });
    });
  });

  describe('multisig-transactions', () => {
    it('multisig-transactions list asks tx-service for executed=true for anonymous', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'links');

      await request(app.getHttpServer())
        .get(
          `/v1/chains/${fx.chain.chainId}/safes/${fx.safe.address}/multisig-transactions?executed=false`,
        )
        .expect(200)
        .expect(({ body }) => {
          expect(JSON.stringify(body)).not.toContain(fx.pending.safeTxHash);
          expect(JSON.stringify(body)).toContain(fx.executed.safeTxHash);
        });
      await request(app.getHttpServer())
        .get(
          `/v1/chains/${fx.chain.chainId}/safes/${fx.safe.address}/multisig-transactions/raw`,
        )
        .expect(200)
        .expect(({ body }) => {
          expect(body.count).toBe(1);
          expect(JSON.stringify(body)).not.toContain(fx.pending.safeTxHash);
          expect(JSON.stringify(body)).not.toContain(
            fx.staleRejection.safeTxHash,
          );
        });

      const listCalls = networkService.get.mock.calls.filter(([args]) => {
        return args.url === multisigTransactionsUrl(fx);
      });
      expect(listCalls).toHaveLength(2);
      listCalls.forEach(([args]) => {
        expect(args.networkRequest?.params?.executed).toBe(true);
      });
    });
  });

  describe('details', () => {
    it('details 404 for anonymous by multisig_ id and by bare safeTxHash', async () => {
      const fx = await buildFixture();
      const otherSafe = safeBuilder().build();
      mockNetwork(fx, 'shared');

      for (const id of [
        multisigId(fx.safe.address, fx.pending),
        // The Safe is taken from the transaction, not from the id
        multisigId(otherSafe.address, fx.pending),
        fx.pending.safeTxHash,
      ]) {
        await request(app.getHttpServer())
          .get(detailsPath(fx, id))
          .expect(404)
          .expect({ code: 404, message: 'An error occurred' });
      }
    });

    it('details 200 with owner session', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(detailsPath(fx, fx.pending.safeTxHash))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200)
        .expect(({ body }) => {
          expect(body.txId).toBe(multisigId(fx.safe.address, fx.pending));
        });
    });

    it('raw 404', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'links');

      await request(app.getHttpServer())
        .get(
          `/v1/chains/${fx.chain.chainId}/multisig-transactions/${fx.pending.safeTxHash}/raw`,
        )
        .expect(404)
        .expect({ code: 404, message: 'An error occurred' });
    });

    it('raw 404 for anonymous when the hidden transaction fails verification', async () => {
      const fx = await buildFixture();
      fx.pending.confirmations![0].signature = faker.string.hexadecimal({
        length: 130,
        casing: 'lower',
      }) as `0x${string}`;
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(
          `/v1/chains/${fx.chain.chainId}/multisig-transactions/${fx.pending.safeTxHash}/raw`,
        )
        .expect(404)
        .expect({ code: 404, message: 'An error occurred' });
    });

    it('raw of an off Safe is read without cache', async () => {
      const fx = await buildFixture();
      const rawPath = `/v1/chains/${fx.chain.chainId}/multisig-transactions/${fx.pending.safeTxHash}/raw`;
      const pendingUrl = txServiceUrl(
        fx,
        `/api/v2/multisig-transactions/${fx.pending.safeTxHash}/`,
      );
      mockNetwork(fx, 'off');
      const mockGet = networkService.get.getMockImplementation()!;
      networkService.get.mockImplementation((args) => {
        return args.url === pendingUrl ? notFound(args.url) : mockGet(args);
      });

      // Requested before the transaction is proposed
      await request(app.getHttpServer()).get(rawPath).expect(404);
      mockNetwork(fx, 'off');

      await request(app.getHttpServer())
        .get(rawPath)
        .expect(200)
        .expect(({ body }) => {
          expect(body.safeTxHash).toBe(fx.pending.safeTxHash);
        });
      // The 404 of the raw route was not cached for the cached routes either
      await request(app.getHttpServer())
        .get(detailsPath(fx, multisigId(fx.safe.address, fx.pending)))
        .expect(200)
        .expect(({ body }) => {
          expect(body.txId).toBe(multisigId(fx.safe.address, fx.pending));
        });
    });

    it.each([
      ['enforcement off', 'off' as const, false],
      ['log mode, owner', 'log' as const, true],
      ['enforce, owner', 'enforce' as const, true],
    ])(
      'pending details of a private queue chain are read past the cache (%s)',
      async (_, enforcement, asOwner) => {
        await app.close();
        await initApp(enforcement);
        const fx = await buildFixture();
        mockNetwork(fx, 'shared');
        const cookie = asOwner ? [ownerCookie(fx)] : [];

        await request(app.getHttpServer())
          .get(detailsPath(fx, fx.pending.safeTxHash))
          .set('Cookie', cookie)
          .expect(200)
          .expect(({ body }) => {
            expect(body.detailedExecutionInfo.confirmations).toHaveLength(1);
          });
        // Its events are replaced by PRIVATE_QUEUE_UPDATED, which clears no per-hash entry
        fx.pending.confirmations = [];
        mockNetwork(fx, 'shared');

        await request(app.getHttpServer())
          .get(detailsPath(fx, fx.pending.safeTxHash))
          .set('Cookie', cookie)
          .expect(200)
          .expect(({ body }) => {
            expect(body.detailedExecutionInfo.confirmations).toHaveLength(0);
          });
      },
    );

    it('pending details deleted by a switch to off are not served from the cache', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'off');
      const pendingUrl = txServiceUrl(
        fx,
        `/api/v2/multisig-transactions/${fx.pending.safeTxHash}/`,
      );

      await request(app.getHttpServer())
        .get(detailsPath(fx, fx.pending.safeTxHash))
        .expect(200);
      const mockGet = networkService.get.getMockImplementation()!;
      networkService.get.mockImplementation((args) => {
        return args.url === pendingUrl ? notFound(args.url) : mockGet(args);
      });

      await request(app.getHttpServer())
        .get(detailsPath(fx, fx.pending.safeTxHash))
        .expect(404);
    });

    it('details of a chain without the private queue stay cached', async () => {
      const fx = await buildFixture([]);
      mockNetwork(fx, null);

      for (const expected of [1, 1]) {
        await request(app.getHttpServer())
          .get(detailsPath(fx, fx.pending.safeTxHash))
          .expect(200)
          .expect(({ body }) => {
            expect(body.detailedExecutionInfo.confirmations).toHaveLength(
              expected,
            );
          });
        fx.pending.confirmations = [];
        mockNetwork(fx, null);
      }
    });

    it('executed details unchanged for anonymous', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(detailsPath(fx, multisigId(fx.safe.address, fx.executed)))
        .expect(200)
        .expect(({ body }) => {
          expect(body.txId).toBe(multisigId(fx.safe.address, fx.executed));
          expect(body.txStatus).toBe('SUCCESS');
          // The pending rejection of the executed transaction is not used
          expect(body.detailedExecutionInfo.rejectors).toEqual([]);
        });
      await request(app.getHttpServer())
        .get(
          `/v1/chains/${fx.chain.chainId}/multisig-transactions/${fx.executed.safeTxHash}/raw`,
        )
        .expect(200)
        .expect(({ body }) => {
          expect(body.safeTxHash).toBe(fx.executed.safeTxHash);
        });

      const listCalls = networkService.get.mock.calls.filter(([args]) => {
        return args.url === multisigTransactionsUrl(fx);
      });
      expect(listCalls.length).toBeGreaterThan(0);
      listCalls.forEach(([args]) => {
        expect(args.networkRequest?.params?.executed).toBe(true);
      });
    });
  });

  describe('hidden and unknown transactions are indistinguishable', () => {
    type Probe = (fx: Fixture, safeTxHash: string) => request.Test;

    const probes: Record<string, Probe> = {
      'details by bare safeTxHash': (fx, hash) =>
        request(app.getHttpServer()).get(detailsPath(fx, hash)),
      'details by multisig_ id': (fx, hash) =>
        request(app.getHttpServer()).get(
          detailsPath(fx, `multisig_${fx.safe.address}_${hash}`),
        ),
      raw: (fx, hash) =>
        request(app.getHttpServer()).get(
          `/v1/chains/${fx.chain.chainId}/multisig-transactions/${hash}/raw`,
        ),
      delete: (fx, hash) =>
        request(app.getHttpServer())
          .delete(`/v1/chains/${fx.chain.chainId}/transactions/${hash}`)
          .send({ signature: faker.string.hexadecimal({ length: 130 }) }),
    };

    it.each(Object.keys(probes))(
      '%s: same status, body and headers',
      async (name) => {
        const fx = await buildFixture();
        mockNetwork(fx, 'shared');
        const unknownHash = faker.string.hexadecimal({
          length: 64,
          casing: 'lower',
        });

        const hidden = await probes[name](fx, fx.pending.safeTxHash);
        const unknown = await probes[name](fx, unknownHash);

        expect(hidden.status).toBe(404);
        expect(unknown.status).toBe(hidden.status);
        expect(unknown.body).toStrictEqual(hidden.body);
        expect(unknown.headers['cache-control']).toBe(
          hidden.headers['cache-control'],
        );
        expect(unknown.headers['vary']).toBe(hidden.headers['vary']);
        expect(hidden.headers['cache-control']).toBe('private, no-store');
        expect(hidden.headers['vary']).toMatch(/Cookie/);
      },
    );
  });

  describe('delete', () => {
    it('delete 404', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .delete(
          `/v1/chains/${fx.chain.chainId}/transactions/${fx.pending.safeTxHash}`,
        )
        .send({ signature: faker.string.hexadecimal({ length: 130 }) })
        .expect(404)
        .expect({ code: 404, message: 'An error occurred' });

      expect(networkService.delete).not.toHaveBeenCalled();
    });

    it('delete 200 with owner session', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .delete(
          `/v1/chains/${fx.chain.chainId}/transactions/${fx.pending.safeTxHash}`,
        )
        .set('Cookie', [ownerCookie(fx)])
        .send({ signature: faker.string.hexadecimal({ length: 130 }) })
        .expect(200);

      expect(networkService.delete).toHaveBeenCalledTimes(1);
    });
  });

  describe('propose', () => {
    function proposePath(fx: Fixture): string {
      return `/v1/chains/${fx.chain.chainId}/transactions/${fx.safe.address}/propose`;
    }

    it('propose 403 in links', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'links');

      await request(app.getHttpServer())
        .post(proposePath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .send(proposeDto(fx))
        .expect(403)
        .expect({ message: 'Public proposals are disabled for this Safe' });

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('propose 403 without session in shared', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .post(proposePath(fx))
        .send(proposeDto(fx))
        .expect(403)
        .expect({ message: 'Sign in as an owner of this Safe' });

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('propose 200 with owner session in shared', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .post(proposePath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .send(proposeDto(fx))
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ body }) => {
          expect(body.txId).toBe(multisigId(fx.safe.address, fx.pending));
        });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({ url: multisigTransactionsUrl(fx) }),
      );
    });
  });

  describe('confirmations same', () => {
    function confirmationsPath(fx: Fixture): string {
      return `/v1/chains/${fx.chain.chainId}/transactions/${fx.pending.safeTxHash}/confirmations`;
    }

    function confirmationDto(fx: Fixture): object {
      return { signature: fx.pending.confirmations![0].signature };
    }

    it('confirmations 403 in links', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'links');

      await request(app.getHttpServer())
        .post(confirmationsPath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .send(confirmationDto(fx))
        .expect(403)
        .expect({ message: 'Public proposals are disabled for this Safe' });

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('confirmations 403 without session in shared', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .post(confirmationsPath(fx))
        .send(confirmationDto(fx))
        .expect(403)
        .expect({ message: 'Sign in as an owner of this Safe' });

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('confirmations 200 with owner session in shared', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .post(confirmationsPath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .send(confirmationDto(fx))
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ body }) => {
          expect(body.txId).toBe(multisigId(fx.safe.address, fx.pending));
        });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          url: txServiceUrl(
            fx,
            `/api/v1/multisig-transactions/${fx.pending.safeTxHash}/confirmations/`,
          ),
        }),
      );
    });
  });

  it.each([
    ['without the chain feature', [], null],
    ['in mode off', ['PRIVATE_QUEUE'], 'off' as const],
  ])('public Safe unchanged (%s)', async (_, features, mode) => {
    const fx = await buildFixture(features);
    mockNetwork(fx, mode);

    await request(app.getHttpServer())
      .get(queuedPath(fx))
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect(({ body }) => {
        expect(JSON.stringify(body)).toContain(fx.pending.safeTxHash);
      });
    await request(app.getHttpServer())
      .get(detailsPath(fx, fx.pending.safeTxHash))
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect(({ body }) => {
        expect(body.txId).toBe(multisigId(fx.safe.address, fx.pending));
      });
    await request(app.getHttpServer())
      .get(
        `/v1/chains/${fx.chain.chainId}/multisig-transactions/${fx.pending.safeTxHash}/raw`,
      )
      .expect(200)
      .expect(({ body }) => {
        expect(body.safeTxHash).toBe(fx.pending.safeTxHash);
      });
    await request(app.getHttpServer())
      .post(
        `/v1/chains/${fx.chain.chainId}/transactions/${fx.safe.address}/propose`,
      )
      .send(proposeDto(fx))
      .expect(200);

    const listCalls = networkService.get.mock.calls.filter(([args]) => {
      return args.url === multisigTransactionsUrl(fx);
    });
    listCalls.forEach(([args]) => {
      expect(args.networkRequest?.params?.executed).not.toBe(true);
    });
    if (mode === null) {
      expect(wasCalledWithUrl(networkService.get, privateQueueUrl(fx))).toBe(
        false,
      );
    }
  });

  it('no-store headers on hidden Safe', async () => {
    const fx = await buildFixture();
    mockNetwork(fx, 'shared');
    const safePath = `/v1/chains/${fx.chain.chainId}/safes/${fx.safe.address}`;

    for (const cookie of [[], [ownerCookie(fx)]]) {
      for (const path of [
        `${safePath}/transactions/queued`,
        `${safePath}/transactions/history`,
        `${safePath}/multisig-transactions`,
        `${safePath}/multisig-transactions/raw`,
        detailsPath(fx, fx.pending.safeTxHash),
        detailsPath(fx, multisigId(fx.safe.address, fx.executed)),
        `/v1/chains/${fx.chain.chainId}/multisig-transactions/${fx.pending.safeTxHash}/raw`,
      ]) {
        await request(app.getHttpServer())
          .get(path)
          .set('Cookie', cookie)
          .expect('Cache-Control', 'private, no-store')
          .expect('Vary', /Cookie/);
      }
    }
  });

  it('log mode hides nothing and logs what would be hidden', async () => {
    await app.close();
    await initApp('log');
    const fx = await buildFixture();
    mockNetwork(fx, 'shared');

    await request(app.getHttpServer())
      .get(queuedPath(fx))
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect(({ body }) => {
        expect(JSON.stringify(body)).toContain(fx.pending.safeTxHash);
      });
    await request(app.getHttpServer())
      .post(
        `/v1/chains/${fx.chain.chainId}/transactions/${fx.safe.address}/propose`,
      )
      .send(proposeDto(fx))
      .expect(200);

    expect(loggingService.info).toHaveBeenCalledWith({
      type: 'private_queue_would_hide',
      chainId: fx.chain.chainId,
      safe: fx.safe.address,
      route: 'transactions/queued',
      count: 1,
    });
    expect(loggingService.info).toHaveBeenCalledWith({
      type: 'private_queue_would_refuse',
      chainId: fx.chain.chainId,
      safe: fx.safe.address,
      route: 'transactions/propose',
      count: 1,
    });
  });

  it('owner request then anonymous request returns no pending rows', async () => {
    const fx = await buildFixture();
    mockNetwork(fx, 'shared');
    const listPath = `/v1/chains/${fx.chain.chainId}/safes/${fx.safe.address}/multisig-transactions`;

    // The owner fills the shared cache with pending rows
    await request(app.getHttpServer())
      .get(queuedPath(fx))
      .set('Cookie', [ownerCookie(fx)])
      .expect(200)
      .expect(({ body }) => {
        expect(JSON.stringify(body)).toContain(fx.pending.safeTxHash);
      });
    await request(app.getHttpServer())
      .get(listPath)
      .set('Cookie', [ownerCookie(fx)])
      .expect(200)
      .expect(({ body }) => {
        expect(JSON.stringify(body)).toContain(fx.pending.safeTxHash);
      });
    await request(app.getHttpServer())
      .get(detailsPath(fx, fx.pending.safeTxHash))
      .set('Cookie', [ownerCookie(fx)])
      .expect(200);
    const singleTxCalls = (): number => {
      return networkService.get.mock.calls.filter(([args]) => {
        return (
          args.url ===
          txServiceUrl(
            fx,
            `/api/v2/multisig-transactions/${fx.pending.safeTxHash}/`,
          )
        );
      }).length;
    };
    const singleTxCallsAfterOwner = singleTxCalls();

    for (const path of [
      queuedPath(fx),
      listPath,
      `${listPath}?executed=false`,
    ]) {
      await request(app.getHttpServer())
        .get(path)
        .expect(200)
        .expect(({ body }) => {
          expect(JSON.stringify(body)).not.toContain(fx.pending.safeTxHash);
        });
    }
    await request(app.getHttpServer())
      .get(detailsPath(fx, fx.pending.safeTxHash))
      .expect(404);

    // The anonymous details request was answered from the shared cache
    expect(singleTxCalls()).toBe(singleTxCallsAfterOwner);
  });
});
