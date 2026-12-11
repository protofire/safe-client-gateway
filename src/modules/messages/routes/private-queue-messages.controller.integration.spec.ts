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
import {
  messageBuilder,
  toJson as messageToJson,
} from '@/modules/messages/domain/entities/__tests__/message.builder';
import type { Message } from '@/modules/messages/domain/entities/message.entity';
import { createMessageDtoBuilder } from '@/modules/messages/routes/entities/__tests__/create-message.dto.builder';
import { updateMessageSignatureDtoBuilder } from '@/modules/messages/routes/entities/__tests__/update-message-signature.dto.builder';
import { MessagesController } from '@/modules/messages/routes/messages.controller';
import { privateQueueModeRecordBuilder } from '@/modules/private-queue/domain/entities/__tests__/private-queue-mode.builder';
import type { PrivateQueueMode } from '@/modules/private-queue/domain/entities/private-queue-mode.entity';
import { safeBuilder } from '@/modules/safe/domain/entities/__tests__/safe.builder';
import type { Safe } from '@/modules/safe/domain/entities/safe.entity';
import { rawify } from '@/validation/entities/raw.entity';

type Fixture = {
  chain: Chain;
  safe: Safe;
  owner: PrivateKeyAccount;
  message: Message;
};

describe('Private queue - Messages Controller', () => {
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
      .with('threshold', 2)
      .build();
    const message = await messageBuilder()
      .with('safe', safe.address)
      .with('safeAppId', null)
      .buildWithConfirmations({
        chainId: chain.chainId,
        safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
    return { chain, safe, owner, message };
  }

  function txServiceUrl(fx: Fixture, path: string): string {
    return `${fx.chain.transactionService}${path}`;
  }

  function messageUrl(fx: Fixture): string {
    return txServiceUrl(fx, `/api/v1/messages/${fx.message.messageHash}`);
  }

  function messagesUrl(fx: Fixture): string {
    return txServiceUrl(fx, `/api/v1/safes/${fx.safe.address}/messages/`);
  }

  function notFound(url: string): Promise<never> {
    return Promise.reject(
      new NetworkResponseError(new URL(url), { status: 404 } as Response),
    );
  }

  function mockNetwork(fx: Fixture, mode: PrivateQueueMode | null): void {
    const record = privateQueueModeRecordBuilder()
      .with('address', fx.safe.address)
      .with('mode', mode ?? 'off')
      .build();
    networkService.get.mockImplementation(({ url }) => {
      switch (url) {
        case `${safeConfigUrl}/api/v1/chains/${fx.chain.chainId}`:
          return Promise.resolve({ status: 200, data: rawify(fx.chain) });
        case txServiceUrl(fx, `/api/v1/safes/${fx.safe.address}`):
          return Promise.resolve({ status: 200, data: rawify(fx.safe) });
        case txServiceUrl(
          fx,
          `/api/v1/safes/${fx.safe.address}/private-queue/`,
        ):
          return mode === null
            ? notFound(url)
            : Promise.resolve({ status: 200, data: rawify(record) });
        case messageUrl(fx):
          return Promise.resolve({
            status: 200,
            data: rawify(messageToJson(fx.message)),
          });
        case messagesUrl(fx):
          return Promise.resolve({
            status: 200,
            data: rawify(
              pageBuilder()
                .with('count', 1)
                .with('next', null)
                .with('previous', null)
                .with('results', [messageToJson(fx.message)])
                .build(),
            ),
          });
        default:
          return notFound(url);
      }
    });
    networkService.post.mockImplementation(({ url }) => {
      if (url === messagesUrl(fx) || url === `${messageUrl(fx)}/signatures/`) {
        return Promise.resolve({ status: 201, data: rawify({}) });
      }
      return notFound(url);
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

  function messagePath(fx: Fixture): string {
    return `/v1/chains/${fx.chain.chainId}/messages/${fx.message.messageHash}`;
  }

  function messagesPath(fx: Fixture): string {
    return `/v1/chains/${fx.chain.chainId}/safes/${fx.safe.address}/messages`;
  }

  function createMessageDto(fx: Fixture): object {
    return createMessageDtoBuilder()
      .with('message', fx.message.message)
      .with('signature', fx.message.confirmations[0].signature)
      .build();
  }

  function signatureDto(fx: Fixture): object {
    return updateMessageSignatureDtoBuilder()
      .with('signature', fx.message.confirmations[0].signature)
      .build();
  }

  function wasCalledWithUrl(
    mock: jest.MockedFunction<INetworkService['get' | 'post']>,
    url: string,
  ): boolean {
    return mock.mock.calls.some(([args]) => args.url === url);
  }

  it('applies the AnonymousFallbackAuthGuard to the message routes', () => {
    [
      MessagesController.prototype.getMessageByHash,
      MessagesController.prototype.getMessagesBySafe,
      MessagesController.prototype.createMessage,
      MessagesController.prototype.updateMessageSignature,
    ].forEach((fn) => checkGuardIsApplied(AnonymousFallbackAuthGuard, fn));
  });

  it('404s a hidden and an unknown message identically', async () => {
    const fx = await buildFixture();
    mockNetwork(fx, 'shared');
    const unknownHash = faker.string.hexadecimal({
      length: 64,
      casing: 'lower',
    });

    const hidden = await request(app.getHttpServer()).get(messagePath(fx));
    const unknown = await request(app.getHttpServer()).get(
      `/v1/chains/${fx.chain.chainId}/messages/${unknownHash}`,
    );

    expect(hidden.status).toBe(404);
    expect(unknown.status).toBe(hidden.status);
    expect(unknown.body).toStrictEqual(hidden.body);
    expect(unknown.headers['cache-control']).toBe(
      hidden.headers['cache-control'],
    );
    expect(unknown.headers['vary']).toBe(hidden.headers['vary']);
    expect(hidden.headers['cache-control']).toBe('private, no-store');
  });

  describe('messages hidden for anonymous, visible for owner session', () => {
    it.each(['links', 'shared'] as const)(
      'lists no messages and 404s the message for anonymous (%s)',
      async (mode) => {
        const fx = await buildFixture();
        mockNetwork(fx, mode);

        await request(app.getHttpServer())
          .get(messagesPath(fx))
          .expect(200)
          .expect('Cache-Control', 'private, no-store')
          .expect('Vary', /Cookie/)
          .expect({ count: 0, next: null, previous: null, results: [] });
        await request(app.getHttpServer())
          .get(messagePath(fx))
          .expect(404)
          .expect('Cache-Control', 'private, no-store')
          .expect({ code: 404, message: 'An error occurred' });

        expect(wasCalledWithUrl(networkService.get, messagesUrl(fx))).toBe(
          false,
        );
      },
    );

    it('lists and returns the message for the owner session from another chain', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(messagesPath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ body }) => {
          expect(body.count).toBe(1);
          expect(JSON.stringify(body)).toContain(fx.message.messageHash);
        });
      await request(app.getHttpServer())
        .get(messagePath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ body }) => {
          expect(body.messageHash).toBe(fx.message.messageHash);
        });
    });

    it('reads the message of a private Safe without cache', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(messagePath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200);
      // A new signature: no event clears the message of a private Safe
      const modified = faker.date.recent();
      fx.message.modified = modified;

      await request(app.getHttpServer())
        .get(messagePath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200)
        .expect(({ body }) => {
          expect(body.modifiedTimestamp).toBe(modified.getTime());
        });
    });

    it.each([
      ['enforcement off', 'off' as const, false],
      ['log mode, owner', 'log' as const, true],
    ])(
      'reads a message of a private queue chain without cache (%s)',
      async (_, enforcement, asOwner) => {
        await app.close();
        await initApp(enforcement);
        const fx = await buildFixture();
        mockNetwork(fx, 'shared');
        const cookie = asOwner ? [ownerCookie(fx)] : [];

        await request(app.getHttpServer())
          .get(messagePath(fx))
          .set('Cookie', cookie)
          .expect(200);
        const modified = faker.date.recent();
        fx.message.modified = modified;

        await request(app.getHttpServer())
          .get(messagePath(fx))
          .set('Cookie', cookie)
          .expect(200)
          .expect(({ body }) => {
            expect(body.modifiedTimestamp).toBe(modified.getTime());
          });
      },
    );

    it('keeps the message of a chain without the private queue cached', async () => {
      const fx = await buildFixture([]);
      mockNetwork(fx, null);
      const modified = fx.message.modified;

      await request(app.getHttpServer()).get(messagePath(fx)).expect(200);
      fx.message.modified = faker.date.recent();

      await request(app.getHttpServer())
        .get(messagePath(fx))
        .expect(200)
        .expect(({ body }) => {
          expect(body.modifiedTimestamp).toBe(modified?.getTime() ?? null);
        });
    });

    it('owner request then anonymous request returns no message', async () => {
      const fx = await buildFixture();
      mockNetwork(fx, 'shared');

      await request(app.getHttpServer())
        .get(messagesPath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200);
      await request(app.getHttpServer())
        .get(messagePath(fx))
        .set('Cookie', [ownerCookie(fx)])
        .expect(200);

      await request(app.getHttpServer())
        .get(messagesPath(fx))
        .expect(200)
        .expect(({ body }) => {
          expect(JSON.stringify(body)).not.toContain(fx.message.messageHash);
        });
      await request(app.getHttpServer()).get(messagePath(fx)).expect(404);
    });
  });

  describe('message POST 403 without session', () => {
    it.each(['links', 'shared'] as const)(
      'refuses messages without session (%s)',
      async (mode) => {
        const fx = await buildFixture();
        mockNetwork(fx, mode);

        await request(app.getHttpServer())
          .post(messagesPath(fx))
          .send(createMessageDto(fx))
          .expect(403)
          .expect({ message: 'Sign in as an owner of this Safe' });
        await request(app.getHttpServer())
          .post(`${messagePath(fx)}/signatures`)
          .send(signatureDto(fx))
          .expect(403)
          .expect({ message: 'Sign in as an owner of this Safe' });

        expect(networkService.post).not.toHaveBeenCalled();
      },
    );

    it.each(['links', 'shared'] as const)(
      'accepts messages from the owner session (%s)',
      async (mode) => {
        const fx = await buildFixture();
        mockNetwork(fx, mode);

        await request(app.getHttpServer())
          .post(messagesPath(fx))
          .set('Cookie', [ownerCookie(fx)])
          .send(createMessageDto(fx))
          .expect(200)
          .expect('Cache-Control', 'private, no-store');
        await request(app.getHttpServer())
          .post(`${messagePath(fx)}/signatures`)
          .set('Cookie', [ownerCookie(fx)])
          .send(signatureDto(fx))
          .expect(200);

        expect(wasCalledWithUrl(networkService.post, messagesUrl(fx))).toBe(
          true,
        );
        expect(
          wasCalledWithUrl(
            networkService.post,
            `${messageUrl(fx)}/signatures/`,
          ),
        ).toBe(true);
        // The message content of a private Safe is not logged
        expect(loggingService.info).not.toHaveBeenCalledWith(
          expect.objectContaining({ message: expect.anything() }),
        );
      },
    );
  });

  it.each([
    ['without the chain feature', [], null],
    ['in mode off', ['PRIVATE_QUEUE'], 'off' as const],
  ])('public Safe messages unchanged (%s)', async (_, features, mode) => {
    const fx = await buildFixture(features);
    mockNetwork(fx, mode);

    await request(app.getHttpServer())
      .get(messagesPath(fx))
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect(({ body }) => {
        expect(JSON.stringify(body)).toContain(fx.message.messageHash);
      });
    await request(app.getHttpServer())
      .get(messagePath(fx))
      .expect(200)
      .expect('Cache-Control', 'no-cache');
    await request(app.getHttpServer())
      .post(messagesPath(fx))
      .send(createMessageDto(fx))
      .expect(200);
    await request(app.getHttpServer())
      .post(`${messagePath(fx)}/signatures`)
      .send(signatureDto(fx))
      .expect(200);

    if (mode === null) {
      expect(
        wasCalledWithUrl(
          networkService.get,
          txServiceUrl(fx, `/api/v1/safes/${fx.safe.address}/private-queue/`),
        ),
      ).toBe(false);
    }
  });

  it('log mode hides nothing and logs what would be hidden', async () => {
    await app.close();
    await initApp('log');
    const fx = await buildFixture();
    mockNetwork(fx, 'shared');

    await request(app.getHttpServer())
      .get(messagesPath(fx))
      .expect(200)
      .expect('Cache-Control', 'no-cache')
      .expect(({ body }) => {
        expect(JSON.stringify(body)).toContain(fx.message.messageHash);
      });
    await request(app.getHttpServer()).get(messagePath(fx)).expect(200);
    await request(app.getHttpServer())
      .post(messagesPath(fx))
      .send(createMessageDto(fx))
      .expect(200);

    expect(loggingService.info).toHaveBeenCalledWith({
      type: 'private_queue_would_hide',
      chainId: fx.chain.chainId,
      safe: fx.safe.address,
      route: 'safes/:safeAddress/messages',
      count: 1,
    });
    expect(loggingService.info).toHaveBeenCalledWith({
      type: 'private_queue_would_hide',
      chainId: fx.chain.chainId,
      safe: fx.safe.address,
      route: 'messages/:messageHash',
      count: 1,
    });
    expect(loggingService.info).toHaveBeenCalledWith({
      type: 'private_queue_would_refuse',
      chainId: fx.chain.chainId,
      safe: fx.safe.address,
      route: 'safes/:safeAddress/messages (create)',
      count: 1,
    });
  });
});
