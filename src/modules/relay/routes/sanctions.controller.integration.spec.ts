import request from 'supertest';
import configuration from '@/config/entities/__tests__/configuration';
import { TestAppProvider } from '@/__tests__/test-app.provider';
import { IConfigurationService } from '@/config/configuration.service.interface';
import type { INetworkService } from '@/datasources/network/network.service.interface';
import { NetworkService } from '@/datasources/network/network.service.interface';
import type { INestApplication } from '@nestjs/common';
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { rawify } from '@/validation/entities/raw.entity';
import { createTestModule } from '@/__tests__/testing-module';
import type { Server } from 'net';
import { LoggingService } from '@/logging/logging.interface';
import type { ILoggingService } from '@/logging/logging.interface';
import type { SanctionsConfiguration } from '@/modules/relay/domain/sanctions/sanctions-list.service';

const listUrl = 'https://lists.example/sanctioned-evm/latest.json';
const chainId = '42161';
const url = `/v1/chains/${chainId}/sanctions/screen`;
const source = 'safenet-check';

describe('Sanctions controller - internal screening', () => {
  let app: INestApplication<Server>;
  let networkService: jest.MockedObjectDeep<INetworkService>;
  let loggingService: ILoggingService;
  let authorization: string;
  let listed: string;
  let clean: string;
  let listPayload: Record<string, unknown>;

  async function initApp(
    sanctions: Partial<SanctionsConfiguration> = {},
  ): Promise<void> {
    const moduleFixture = await createTestModule({
      config: () => ({
        ...configuration(),
        relay: {
          ...configuration().relay,
          sanctions: {
            listUrl,
            maxStalenessHours: 48,
            extraAddresses: [],
            disabled: false,
            ...sanctions,
          },
        },
      }),
    });
    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    authorization = `Basic ${configurationService.getOrThrow<string>('auth.token')}`;
    networkService = moduleFixture.get(NetworkService);
    // The list must resolve before app.init() triggers onModuleInit -> refresh()
    networkService.get.mockImplementation(({ url }) => {
      if (url === listUrl) {
        return Promise.resolve({ status: 200, data: rawify(listPayload) });
      }
      return Promise.reject(`No matching rule for url: ${url}`);
    });
    loggingService = moduleFixture.get<ILoggingService>(LoggingService);
    jest.spyOn(loggingService, 'info');
    jest.spyOn(loggingService, 'warn');

    app = await new TestAppProvider().provide(moduleFixture);
    await app.init();
  }

  beforeEach(() => {
    jest.resetAllMocks();
    listed = faker.finance.ethereumAddress().toLowerCase();
    clean = getAddress(faker.finance.ethereumAddress());
    listPayload = {
      schema: 1,
      sourceSha256: 'a'.repeat(64),
      sourcePublishDate: 'x',
      generatedAt: new Date().toISOString(),
      checkedAt: new Date().toISOString(),
      count: 1,
      addresses: [listed],
    };
  });

  afterEach(async () => {
    await app.close();
  });

  describe('list available', () => {
    beforeEach(() => initApp());

    it('answers 200 clear with the list version and writes the audit event', async () => {
      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', authorization)
        .send({ addresses: [clean, clean.toLowerCase()], source })
        .expect(200)
        .expect({
          result: 'clear',
          list: {
            sourceSha256: 'a'.repeat(64),
            sourcePublishDate: 'x',
            checkedAt: listPayload.checkedAt,
          },
        });

      expect(loggingService.info).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'SANCTIONS_SCREENING',
          chainId,
          source,
          result: 'clear',
          screened: [{ address: clean, role: 'requested' }],
        }),
      );
    });

    it('answers 403 SANCTIONED on a hit without naming the address, and logs the match', async () => {
      const res = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', authorization)
        .send({ addresses: [clean, listed], source })
        .expect(403);

      expect(res.body).toEqual({
        code: 'SANCTIONED',
        message: 'One or more addresses cannot be accepted.',
      });
      expect(JSON.stringify(res.body).toLowerCase()).not.toContain(listed);
      expect(loggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'SANCTIONS_SCREENING',
          chainId,
          source,
          result: 'hit',
          matches: [getAddress(listed)],
        }),
      );
    });

    it.each([
      ['no Authorization header', undefined],
      ['a wrong token', 'Basic wrong'],
    ])('answers 403 with %s and does not screen', async (_, header) => {
      const req = request(app.getHttpServer()).post(url);
      if (header) {
        req.set('Authorization', header);
      }
      await req.send({ addresses: [listed], source }).expect(403);
      expect(loggingService.warn).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'SANCTIONS_SCREENING' }),
      );
    });

    it.each([
      ['an invalid address', { addresses: ['0x1234'], source }],
      ['no addresses', { addresses: [], source }],
      [
        'more than 20 addresses',
        {
          addresses: Array.from({ length: 21 }, () =>
            faker.finance.ethereumAddress(),
          ),
          source,
        },
      ],
      ['a missing source', { addresses: [clean] }],
    ])('answers 422 for %s', async (_, body) => {
      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', authorization)
        .send(body)
        .expect(422);
    });

    it('answers 422 for a non-numeric chainId', async () => {
      await request(app.getHttpServer())
        .post('/v1/chains/abc/sanctions/screen')
        .set('Authorization', authorization)
        .send({ addresses: [clean], source })
        .expect(422);
    });
  });

  describe('stale list', () => {
    beforeEach(() => {
      listPayload.checkedAt = new Date(
        Date.now() - 49 * 60 * 60 * 1000,
      ).toISOString();
      return initApp();
    });

    it('answers 503 SCREENING_UNAVAILABLE', async () => {
      const res = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', authorization)
        .send({ addresses: [clean], source })
        .expect(503);

      expect(res.body).toEqual({
        code: 'SCREENING_UNAVAILABLE',
        message: 'Sanctions screening is temporarily unavailable.',
      });
    });
  });

  describe('screening disabled', () => {
    beforeEach(() => initApp({ listUrl: undefined, disabled: true }));

    it('answers 200 disabled', async () => {
      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', authorization)
        .send({ addresses: [listed], source })
        .expect(200)
        .expect({ result: 'disabled' });
    });
  });
});
