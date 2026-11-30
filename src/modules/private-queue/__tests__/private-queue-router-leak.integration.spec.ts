import request from 'supertest';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'net';
import type { PrivateKeyAccount } from 'viem';
import { getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { TestAppProvider } from '@/__tests__/test-app.provider';
import { createTestModule } from '@/__tests__/testing-module';
import { IConfigurationService } from '@/config/configuration.service.interface';
import configuration from '@/config/entities/__tests__/configuration';
import { IJwtService } from '@/datasources/jwt/jwt.service.interface';
import { NetworkResponseError } from '@/datasources/network/entities/network.error.entity';
import type { INetworkService } from '@/datasources/network/network.service.interface';
import { NetworkService } from '@/datasources/network/network.service.interface';
import { SignatureType } from '@/domain/common/entities/signature-type.entity';
import { pageBuilder } from '@/domain/entities/__tests__/page.builder';
import {
  messageBuilder,
  toJson as messageToJson,
} from '@/modules/messages/domain/entities/__tests__/message.builder';
import type { Message } from '@/modules/messages/domain/entities/message.entity';
import { authPayloadDtoBuilder } from '@/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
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
import { NULL_ADDRESS } from '@/routes/common/constants';
import { rawify } from '@/validation/entities/raw.entity';

type Fixture = {
  chain: Chain;
  safe: Safe;
  owner: PrivateKeyAccount;
  pending: MultisigTransaction;
  executed: MultisigTransaction;
  message: Message;
};

/**
 * Registered GET routes that are not requested, each with the reason.
 * A registered route that is neither requested nor listed here fails the test.
 */
const SKIPPED_ROUTES: Record<string, string> = {
  '/{*any}': 'catch-all that answers 404 for unknown paths, no data',
  '/api/swagger-ui-init.js': 'static Swagger UI asset, no Safe data',
  '/api/api/swagger-ui-init.js': 'static Swagger UI asset, no Safe data',
  '/api': 'static Swagger UI page, no Safe data',
  '/api/index.html': 'static Swagger UI page, no Safe data',
  '/api/LICENSE': 'static Swagger UI asset, no Safe data',
  '/api/': 'static Swagger UI page, no Safe data',
  '/api-json': 'generated OpenAPI document, no Safe data',
  '/api-yaml': 'generated OpenAPI document, no Safe data',
  '/health/live': 'liveness probe, answers from process state only',
  '/health/ready': 'readiness probe, answers from process state only',
  '/v1/auth/nonce': 'issues a random SIWE nonce, takes no Safe input',
  '/v1/community/campaigns':
    'community/locking data is served from a separate Safe-agnostic datasource, no tx-service queue involved',
  '/v1/community/campaigns/:resourceId': 'see /v1/community/campaigns',
  '/v1/community/campaigns/:resourceId/activities':
    'see /v1/community/campaigns',
  '/v1/community/campaigns/:resourceId/leaderboard':
    'see /v1/community/campaigns',
  '/v1/community/campaigns/:resourceId/leaderboard/:safeAddress':
    'see /v1/community/campaigns',
  '/v1/community/locking/leaderboard': 'see /v1/community/campaigns',
  '/v1/community/locking/:safeAddress/rank': 'see /v1/community/campaigns',
  '/v1/community/locking/:safeAddress/history': 'see /v1/community/campaigns',
  '/v1/targeted-messaging/outreaches/:outreachId/chains/:chainId/safes/:safeAddress':
    'reads the gateway database only, no tx-service data',
  '/v1/targeted-messaging/outreaches/:outreachId/chains/:chainId/safes/:safeAddress/signers/:signerAddress/submissions':
    'reads the gateway database only, no tx-service data',
  '/v2/chains/:chainId/notifications/devices/:deviceUuid/safes/:safeAddress':
    'reads the gateway database only, no tx-service data',
};

/**
 * Registered GET routes that are requested anonymously and with an owner
 * session. A new route must be added here (or to SKIPPED_ROUTES) on purpose.
 */
const CHECKED_ROUTES: Array<string> = [
  '/about',
  '/v1/chains/:chainId/safes/:safeAddress/balances/:fiatCode',
  '/v1/balances/supported-fiat-codes',
  '/v1/portfolio/:address',
  '/v1/chains',
  '/v1/chains/:chainId',
  '/v1/chains/:chainId/about',
  '/v1/chains/:chainId/about/backbone',
  '/v1/chains/:chainId/about/master-copies',
  '/v1/chains/:chainId/about/indexing',
  '/v1/chains/:chainId/gas-price',
  '/v2/chains/:chainId/safes/:safeAddress/collectibles',
  '/v1/chains/:chainId/contracts/:contractAddress',
  '/v1/chains/:chainId/messages/:messageHash',
  '/v1/chains/:chainId/safes/:safeAddress/messages',
  '/v1/chains/:chainId/owners/:ownerAddress/safes',
  '/v2/owners/:ownerAddress/safes',
  '/v3/owners/:ownerAddress/safes',
  '/v1/chains/:chainId/safes/:safeAddress/private-queue',
  '/v1/chains/:chainId/relay/:safeAddress',
  '/v1/chains/:chainId/relay/status/:taskId',
  '/v1/chains/:chainId/fees',
  '/',
  '/v1/chains/:chainId/safe-apps',
  '/v1/chains/:chainId/safes/:safeAddress',
  '/v1/chains/:chainId/safes/:safeAddress/nonces',
  '/v1/safes',
  '/v2/safes',
  '/v1/chains/:chainId/security/:safeAddress/recipient/:recipientAddress',
  '/v1/chains/:chainId/transactions/:id',
  '/v1/chains/:chainId/multisig-transactions/:safeTxHash/raw',
  '/v1/chains/:chainId/safes/:safeAddress/multisig-transactions/raw',
  '/v1/chains/:chainId/safes/:safeAddress/multisig-transactions',
  '/v1/chains/:chainId/safes/:safeAddress/module-transactions',
  '/v1/chains/:chainId/safes/:safeAddress/incoming-transfers',
  '/v1/chains/:chainId/safes/:safeAddress/transactions/queued',
  '/v1/chains/:chainId/safes/:safeAddress/transactions/history',
  '/v1/chains/:chainId/safes/:safeAddress/transactions/creation',
  '/v1/chains/:chainId/safes/:safeAddress/creation/raw',
  '/v1/chains/:chainId/delegates',
  '/v2/chains/:chainId/delegates',
];

describe('Private queue - router-wide leak test', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let networkService: jest.MockedObjectDeep<INetworkService>;
  let jwtService: IJwtService;

  beforeEach(async () => {
    jest.resetAllMocks();
    const baseConfiguration = configuration();
    const moduleFixture = await createTestModule({
      config: (): typeof baseConfiguration => ({
        ...baseConfiguration,
        privateQueue: { enforcement: 'enforce' },
      }),
    });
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

  async function buildFixture(): Promise<Fixture> {
    const owner = privateKeyToAccount(generatePrivateKey());
    const chain = chainBuilder()
      .with('chainId', faker.string.numeric({ length: 6, exclude: ['0'] }))
      .with('features', ['PRIVATE_QUEUE'])
      .build();
    const safe = safeBuilder()
      .with('owners', [owner.address])
      .with('threshold', 1)
      .with('nonce', faker.number.int({ min: 10, max: 100 }))
      .build();
    const build = (
      nonce: number,
      isExecuted: boolean,
      to: `0x${string}`,
    ): Promise<MultisigTransaction> =>
      multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', nonce)
        .with('isExecuted', isExecuted)
        .with('isSuccessful', isExecuted ? true : null)
        .with('executionDate', isExecuted ? faker.date.recent() : null)
        .with('operation', Operation.CALL)
        .with('gasToken', NULL_ADDRESS)
        .with('trusted', true)
        .with('origin', null)
        .with('to', to)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [owner],
          signatureType: SignatureType.Eoa,
        });
    const pending = await build(
      safe.nonce + 1,
      false,
      getAddress(faker.finance.ethereumAddress()),
    );
    const executed = await build(
      safe.nonce - 1,
      true,
      getAddress(faker.finance.ethereumAddress()),
    );
    const message = await messageBuilder()
      .with('safe', safe.address)
      .with('safeAppId', null)
      .buildWithConfirmations({
        chainId: chain.chainId,
        safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
    return { chain, safe, owner, pending, executed, message };
  }

  function mockNetwork(fx: Fixture, mode: PrivateQueueMode): void {
    const transactions = [fx.pending, fx.executed];
    const txUrl = (path: string): string =>
      `${fx.chain.transactionService}${path}`;
    const record = privateQueueModeRecordBuilder()
      .with('address', fx.safe.address)
      .with('mode', mode)
      .build();
    const page = (results: Array<unknown>): ReturnType<typeof rawify> =>
      rawify(
        pageBuilder()
          .with('count', results.length)
          .with('next', null)
          .with('previous', null)
          .with('results', results)
          .build(),
      );
    networkService.get.mockImplementation(({ url, networkRequest }) => {
      const notFound = (): Promise<never> =>
        Promise.reject(
          new NetworkResponseError(new URL(url), { status: 404 } as Response),
        );
      if (url === `${safeConfigUrl}/api/v1/chains/${fx.chain.chainId}`) {
        return Promise.resolve({ status: 200, data: rawify(fx.chain) });
      }
      if (url === `${safeConfigUrl}/api/v1/chains`) {
        return Promise.resolve({
          status: 200,
          data: rawify(
            pageBuilder()
              .with('count', 1)
              .with('next', null)
              .with('previous', null)
              .with('results', [fx.chain])
              .build(),
          ),
        });
      }
      if (url === txUrl('/api/v1/about/singletons/')) {
        return Promise.resolve({ status: 200, data: rawify([]) });
      }
      if (url === txUrl(`/api/v1/safes/${fx.safe.address}`)) {
        return Promise.resolve({ status: 200, data: rawify(fx.safe) });
      }
      if (url === txUrl(`/api/v1/safes/${fx.safe.address}/private-queue/`)) {
        return Promise.resolve({ status: 200, data: rawify(record) });
      }
      if (url === txUrl(`/api/v1/owners/${fx.owner.address}/safes/`)) {
        return Promise.resolve({
          status: 200,
          data: rawify({ safes: [fx.safe.address] }),
        });
      }
      if (
        url === txUrl(`/api/v2/safes/${fx.safe.address}/multisig-transactions/`)
      ) {
        const executed = networkRequest?.params?.executed;
        const results = transactions.filter(
          (tx) => typeof executed !== 'boolean' || tx.isExecuted === executed,
        );
        return Promise.resolve({
          status: 200,
          data: page(results.map(multisigToJson)),
        });
      }
      if (url === txUrl(`/api/v2/safes/${fx.safe.address}/all-transactions/`)) {
        return Promise.resolve({
          status: 200,
          data: page([multisigToJson(fx.executed)]),
        });
      }
      if (
        url ===
          txUrl(`/api/v1/safes/${fx.safe.address}/module-transactions/`) ||
        url === txUrl(`/api/v1/safes/${fx.safe.address}/transfers/`)
      ) {
        return Promise.resolve({ status: 200, data: page([]) });
      }
      if (url === txUrl(`/api/v1/safes/${fx.safe.address}/balances/`)) {
        return Promise.resolve({ status: 200, data: rawify([]) });
      }
      if (url === txUrl(`/api/v1/safes/${fx.safe.address}/messages/`)) {
        return Promise.resolve({
          status: 200,
          data: page([messageToJson(fx.message)]),
        });
      }
      if (url === txUrl(`/api/v1/messages/${fx.message.messageHash}`)) {
        return Promise.resolve({
          status: 200,
          data: rawify(messageToJson(fx.message)),
        });
      }
      const found = transactions.find(
        (tx) =>
          url === txUrl(`/api/v2/multisig-transactions/${tx.safeTxHash}/`),
      );
      if (found) {
        return Promise.resolve({
          status: 200,
          data: rawify(multisigToJson(found)),
        });
      }
      if (url === `${safeConfigUrl}/api/v1/safe-apps/`) {
        return Promise.resolve({ status: 200, data: rawify([]) });
      }
      return notFound();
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

  type Registered = { method: string; path: string };

  function registeredGetRoutes(): Array<string> {
    const instance = app.getHttpAdapter().getInstance();
    const stack: Array<{
      route?: { path: string; methods: Record<string, boolean> };
    }> = (instance.router ?? instance._router).stack;
    return stack
      .flatMap((layer) =>
        layer.route?.methods.get
          ? [{ method: 'get', path: layer.route.path } as Registered]
          : [],
      )
      .map((r) => r.path);
  }

  const queries: Record<string, (fx: Fixture) => string> = {
    '/v1/safes': (fx) =>
      `?currency=USD&safes=${fx.chain.chainId}:${fx.safe.address}&wallet_address=${fx.owner.address}`,
    '/v2/safes': (fx) =>
      `?currency=USD&safes=${fx.chain.chainId}:${fx.safe.address}&wallet_address=${fx.owner.address}`,
  };

  function paramValue(name: string, fx: Fixture): string {
    const values: Record<string, string> = {
      chainId: fx.chain.chainId,
      safeAddress: fx.safe.address,
      address: fx.safe.address,
      ownerAddress: fx.owner.address,
      signerAddress: fx.owner.address,
      contractAddress: fx.pending.to,
      recipientAddress: fx.pending.to,
      id: `multisig_${fx.safe.address}_${fx.pending.safeTxHash}`,
      safeTxHash: fx.pending.safeTxHash,
      messageHash: fx.message.messageHash,
      fiatCode: 'usd',
      taskId: faker.string.uuid(),
    };
    const value = values[name];
    if (value === undefined) {
      throw new Error(`No value for path parameter :${name}`);
    }
    return value;
  }

  function fillPath(path: string, fx: Fixture): string {
    return (
      path.replace(/:(\w+)/g, (_, name: string) => paramValue(name, fx)) +
      (queries[path]?.(fx) ?? '')
    );
  }

  function leakPatterns(fx: Fixture): Array<{ name: string; regex: RegExp }> {
    const hash = fx.pending.safeTxHash;
    const escape = (s: string): string =>
      s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [
      { name: 'safeTxHash', regex: new RegExp(escape(hash.slice(2)), 'i') },
      { name: 'to', regex: new RegExp(escape(fx.pending.to.slice(2)), 'i') },
      {
        name: 'nonce',
        regex: new RegExp(
          `"nonce"\\s*:\\s*"?${fx.pending.nonce}"?(?![0-9])`,
          'i',
        ),
      },
      {
        name: 'messageHash',
        regex: new RegExp(escape(fx.message.messageHash.slice(2)), 'i'),
      },
      {
        name: 'recommendedNonce',
        regex: new RegExp(
          `"recommendedNonce"\\s*:\\s*"?${fx.pending.nonce + 1}"?(?![0-9])`,
        ),
      },
      {
        name: 'queued',
        regex: /"queued"\s*:\s*[1-9]/,
      },
    ];
  }

  type Result = { path: string; status: number; leaks: Array<string> };

  async function sweep(fx: Fixture, cookie?: string): Promise<Array<Result>> {
    const patterns = leakPatterns(fx);
    const results: Array<Result> = [];
    for (const path of CHECKED_ROUTES) {
      const url = fillPath(path, fx);
      const req = request(app.getHttpServer()).get(url);
      const response = await (cookie ? req.set('Cookie', cookie) : req);
      const body = response.text ?? JSON.stringify(response.body ?? {});
      results.push({
        path,
        status: response.status,
        leaks: patterns.filter((p) => p.regex.test(body)).map((p) => p.name),
      });
    }
    return results;
  }

  it('every registered GET route is checked or skipped with a reason', () => {
    const known = [...CHECKED_ROUTES, ...Object.keys(SKIPPED_ROUTES)];
    const registered = [...new Set(registeredGetRoutes())];

    expect(registered.filter((path) => !known.includes(path))).toEqual([]);
    expect(known.filter((path) => !registered.includes(path))).toEqual([]);
  });

  it.each<PrivateQueueMode>(['shared', 'links'])(
    'no registered GET route leaks the pending transaction to an anonymous caller (%s)',
    async (mode) => {
      const fx = await buildFixture();
      mockNetwork(fx, mode);

      const results = await sweep(fx);

      expect(results.filter((r) => r.leaks.length > 0)).toEqual([]);
      const reached = results
        .filter((r) => r.status === 200)
        .map((r) => r.path);
      expect(reached).toEqual(
        expect.arrayContaining([
          '/v1/chains/:chainId/safes/:safeAddress',
          '/v1/chains/:chainId/safes/:safeAddress/nonces',
          '/v1/chains/:chainId/safes/:safeAddress/transactions/queued',
          '/v1/chains/:chainId/safes/:safeAddress/transactions/history',
          '/v1/chains/:chainId/safes/:safeAddress/multisig-transactions',
          '/v1/safes',
          '/v2/safes',
        ]),
      );
    },
  );

  it('the same sweep finds the pending transaction with an owner session', async () => {
    const fx = await buildFixture();
    mockNetwork(fx, 'shared');

    const results = await sweep(fx, ownerCookie(fx));

    const leaking = results
      .filter((r) => r.leaks.length > 0)
      .map((r) => r.path);
    expect(leaking).toEqual(
      expect.arrayContaining([
        '/v1/chains/:chainId/safes/:safeAddress/transactions/queued',
        '/v1/chains/:chainId/transactions/:id',
        '/v1/chains/:chainId/safes/:safeAddress/multisig-transactions',
        '/v1/chains/:chainId/safes/:safeAddress/multisig-transactions/raw',
        '/v1/chains/:chainId/multisig-transactions/:safeTxHash/raw',
        '/v1/chains/:chainId/messages/:messageHash',
        '/v1/chains/:chainId/safes/:safeAddress/messages',
        '/v1/chains/:chainId/safes/:safeAddress/nonces',
      ]),
    );
    expect(new Set(results.flatMap((r) => r.leaks))).toEqual(
      new Set(leakPatterns(fx).map((p) => p.name)),
    );
  });
});
