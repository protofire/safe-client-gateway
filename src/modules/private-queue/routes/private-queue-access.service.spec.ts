import { faker } from '@faker-js/faker';
import { type Address, getAddress } from 'viem';
import { FakeConfigurationService } from '@/config/__tests__/fake.configuration.service';
import type { ITransactionApi } from '@/domain/interfaces/transaction-api.interface';
import type { ITransactionApiManager } from '@/domain/interfaces/transaction-api.manager.interface';
import type { ILoggingService } from '@/logging/logging.interface';
import { authPayloadDtoBuilder } from '@/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '@/modules/auth/domain/entities/auth-payload.entity';
import type { IChainsRepository } from '@/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '@/modules/chains/domain/entities/__tests__/chain.builder';
import { privateQueueModeRecordBuilder } from '@/modules/private-queue/domain/entities/__tests__/private-queue-mode.builder';
import { PrivateQueueRepository } from '@/modules/private-queue/domain/private-queue.repository';
import { PrivateQueueAccessService } from '@/modules/private-queue/routes/private-queue-access.service';
import { safeBuilder } from '@/modules/safe/domain/entities/__tests__/safe.builder';
import { multisigTransactionBuilder } from '@/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { pageBuilder } from '@/domain/entities/__tests__/page.builder';
import type { PrivateQueueCaller } from '@/modules/private-queue/routes/entities/private-queue-caller.entity';
import type { Safe } from '@/modules/safe/domain/entities/safe.entity';
import type { MultisigTransaction } from '@/modules/safe/domain/entities/multisig-transaction.entity';
import type { ISafeRepository } from '@/modules/safe/domain/safe.repository.interface';
import { rawify } from '@/validation/entities/raw.entity';
import { DataSourceError } from '@/domain/errors/data-source.error';

const transactionApi = {
  getPrivateQueueMode: jest.fn(),
  putPrivateQueueMode: jest.fn(),
  clearPrivateQueueMode: jest.fn(),
} as jest.MockedObjectDeep<ITransactionApi>;

const transactionApiManager = {
  getApi: jest.fn(),
} as jest.MockedObjectDeep<ITransactionApiManager>;

const chainsRepository = {
  getChain: jest.fn(),
} as jest.MockedObjectDeep<IChainsRepository>;

const safeRepository = {
  getSafe: jest.fn(),
  getNonces: jest.fn(),
  getTransactionQueue: jest.fn(),
} as jest.MockedObjectDeep<ISafeRepository>;

const loggingService = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
} as jest.MockedObjectDeep<ILoggingService>;

describe('PrivateQueueAccessService', () => {
  let configurationService: FakeConfigurationService;
  let target: PrivateQueueAccessService;

  const chain = chainBuilder().with('features', ['PRIVATE_QUEUE']).build();

  function initTarget(enforcement: 'off' | 'log' | 'enforce'): void {
    configurationService.set('privateQueue.enforcement', enforcement);
    target = new PrivateQueueAccessService(
      new PrivateQueueRepository(
        transactionApiManager,
        chainsRepository,
        loggingService,
      ),
      safeRepository,
      configurationService,
      loggingService,
    );
  }

  beforeEach(() => {
    jest.resetAllMocks();
    configurationService = new FakeConfigurationService();
    transactionApiManager.getApi.mockResolvedValue(transactionApi);
    chainsRepository.getChain.mockResolvedValue(chain);
    initTarget('enforce');
  });

  describe('canRead', () => {
    it('canRead true for owner session issued on another chain', async () => {
      const safe = safeBuilder().build();
      const authPayload = new AuthPayload(
        authPayloadDtoBuilder()
          .with(
            'chain_id',
            faker.string.numeric({ length: 6, exclude: [chain.chainId] }),
          )
          .with('signer_address', safe.owners[0])
          .build(),
      );
      safeRepository.getSafe.mockResolvedValue(safe);

      await expect(
        target.canRead({
          authPayload,
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toBe(true);
      expect(safeRepository.getSafe).toHaveBeenCalledWith({
        chainId: chain.chainId,
        address: safe.address,
      });
    });

    it('canRead false for non-owner', async () => {
      const safe = safeBuilder().build();
      const authPayload = new AuthPayload(
        authPayloadDtoBuilder().with('chain_id', chain.chainId).build(),
      );
      safeRepository.getSafe.mockResolvedValue(safe);

      await expect(
        target.canRead({
          authPayload,
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toBe(false);
    });

    it('canRead false without session', async () => {
      const safe = safeBuilder().build();
      safeRepository.getSafe.mockResolvedValue(safe);

      await expect(
        target.canRead({
          authPayload: new AuthPayload(),
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toBe(false);
      expect(safeRepository.getSafe).not.toHaveBeenCalled();
    });

    it('canRead false after owner removed and Safe cache cleared', async () => {
      const owner = getAddress(faker.finance.ethereumAddress());
      const safe = safeBuilder().with('owners', [owner]).build();
      const authPayload = new AuthPayload(
        authPayloadDtoBuilder()
          .with('chain_id', chain.chainId)
          .with('signer_address', owner)
          .build(),
      );
      // The Safe is read from the cache until the owner change event clears it
      safeRepository.getSafe.mockResolvedValueOnce(safe).mockResolvedValueOnce({
        ...safe,
        owners: [getAddress(faker.finance.ethereumAddress())],
      });
      const args = {
        authPayload,
        chainId: chain.chainId,
        safeAddress: safe.address,
      };

      await expect(target.canRead(args)).resolves.toBe(true);
      await expect(target.canRead(args)).resolves.toBe(false);
    });

    it('canRead false when the Safe cannot be read', async () => {
      const safe = safeBuilder().build();
      const authPayload = new AuthPayload(
        authPayloadDtoBuilder().with('signer_address', safe.owners[0]).build(),
      );
      safeRepository.getSafe.mockRejectedValue(new Error('Not found'));

      await expect(
        target.canRead({
          authPayload,
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toBe(false);
    });
  });

  describe('getPendingAccess', () => {
    function anonymousAccess(safeAddress: Address): Promise<unknown> {
      return target.getPendingAccess({
        authPayload: new AuthPayload(),
        chainId: chain.chainId,
        safeAddress,
      });
    }

    it.each(['links' as const, 'shared' as const])(
      'hidden for %s in enforce mode',
      async (mode) => {
        const record = privateQueueModeRecordBuilder()
          .with('mode', mode)
          .build();
        transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));

        await expect(anonymousAccess(record.address)).resolves.toBe('hidden');
        expect(transactionApi.getPrivateQueueMode).toHaveBeenCalledWith(
          record.address,
        );
      },
    );

    it('public for off in enforce mode', async () => {
      const record = privateQueueModeRecordBuilder()
        .with('mode', 'off')
        .build();
      transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));

      await expect(anonymousAccess(record.address)).resolves.toBe('public');
    });

    it('would_hide in log mode', async () => {
      initTarget('log');
      const record = privateQueueModeRecordBuilder()
        .with('mode', 'shared')
        .build();
      transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));

      await expect(anonymousAccess(record.address)).resolves.toBe('would_hide');
    });

    it('public without a registry call when enforcement is off', async () => {
      initTarget('off');
      const safe = safeBuilder().build();

      await expect(anonymousAccess(safe.address)).resolves.toBe('public');
      expect(transactionApi.getPrivateQueueMode).not.toHaveBeenCalled();
    });

    it('public without a registry call when the chain feature is missing', async () => {
      chainsRepository.getChain.mockResolvedValue(
        chainBuilder().with('features', []).build(),
      );
      const safe = safeBuilder().build();

      await expect(anonymousAccess(safe.address)).resolves.toBe('public');
      expect(transactionApiManager.getApi).not.toHaveBeenCalled();
    });

    it('mode lookup error is treated as shared', async () => {
      const safe = safeBuilder().build();
      transactionApi.getPrivateQueueMode.mockRejectedValue(
        new Error('Service unavailable'),
      );

      await expect(anonymousAccess(safe.address)).resolves.toBe('hidden');
      await expect(
        target.getStatus({
          authPayload: new AuthPayload(),
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toEqual({ mode: 'shared', available: true, canRead: false });
      expect(loggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'private_queue_mode_unavailable',
          chainId: chain.chainId,
          safe: safe.address,
        }),
      );
      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it.each([401, 403, 404])(
      'mode lookup refused with %s is treated as shared and logged as an error',
      async (code) => {
        const safe = safeBuilder().build();
        transactionApi.getPrivateQueueMode.mockRejectedValue(
          new DataSourceError('Not found', code),
        );

        await expect(anonymousAccess(safe.address)).resolves.toBe('hidden');
        expect(loggingService.error).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'private_queue_mode_refused',
            chainId: chain.chainId,
            safe: safe.address,
            hint: expect.stringContaining('TX_SERVICE_API_KEY'),
          }),
        );
        expect(loggingService.warn).not.toHaveBeenCalled();
      },
    );

    it('chain config error goes to the registry', async () => {
      chainsRepository.getChain.mockRejectedValue(new Error('Config error'));
      const record = privateQueueModeRecordBuilder()
        .with('mode', 'shared')
        .build();
      transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));

      await expect(anonymousAccess(record.address)).resolves.toBe('hidden');
    });
  });

  describe('isPrivateQueueChain', () => {
    it('true with the chain feature, in every enforcement', async () => {
      for (const enforcement of ['off', 'log', 'enforce'] as const) {
        initTarget(enforcement);
        await expect(target.isPrivateQueueChain(chain.chainId)).resolves.toBe(
          true,
        );
      }
      expect(transactionApi.getPrivateQueueMode).not.toHaveBeenCalled();
    });

    it('false without the chain feature', async () => {
      chainsRepository.getChain.mockResolvedValue(
        chainBuilder().with('features', []).build(),
      );

      await expect(target.isPrivateQueueChain(chain.chainId)).resolves.toBe(
        false,
      );
    });

    it('true when the chain config cannot be read', async () => {
      chainsRepository.getChain.mockRejectedValue(new Error('Config error'));

      await expect(target.isPrivateQueueChain(chain.chainId)).resolves.toBe(
        true,
      );
    });
  });

  describe('getStatus', () => {
    it('returns off and available false without the chain feature', async () => {
      chainsRepository.getChain.mockResolvedValue(
        chainBuilder().with('features', []).build(),
      );
      const safe = safeBuilder().build();
      const authPayload = new AuthPayload(
        authPayloadDtoBuilder().with('signer_address', safe.owners[0]).build(),
      );

      await expect(
        target.getStatus({
          authPayload,
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toEqual({ mode: 'off', available: false, canRead: false });
      expect(transactionApiManager.getApi).not.toHaveBeenCalled();
      expect(safeRepository.getSafe).not.toHaveBeenCalled();
    });

    it('returns the mode and canRead for an owner', async () => {
      const safe = safeBuilder().build();
      const record = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', 'links')
        .build();
      const authPayload = new AuthPayload(
        authPayloadDtoBuilder().with('signer_address', safe.owners[0]).build(),
      );
      transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));
      safeRepository.getSafe.mockResolvedValue(safe);

      await expect(
        target.getStatus({
          authPayload,
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toEqual({ mode: 'links', available: true, canRead: true });
    });
  });
  describe('getPendingAccess', () => {
    function setupMode(mode: 'off' | 'links' | 'shared'): {
      safe: Safe;
      owner: AuthPayload;
    } {
      const safe = safeBuilder().build();
      const record = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', mode)
        .build();
      transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));
      safeRepository.getSafe.mockResolvedValue(safe);
      const owner = new AuthPayload(
        authPayloadDtoBuilder().with('signer_address', safe.owners[0]).build(),
      );
      return { safe, owner };
    }

    it.each([
      ['enforce' as const, 'owner', 'hidden'],
      ['log' as const, 'public', 'would_hide'],
    ])(
      'in %s mode returns %s for an owner and %s for an anonymous caller',
      async (enforcement, ownerAccess, anonymousAccess) => {
        initTarget(enforcement);
        const { safe, owner } = setupMode('shared');

        await expect(
          target.getPendingAccess({
            authPayload: owner,
            chainId: chain.chainId,
            safeAddress: safe.address,
          }),
        ).resolves.toBe(ownerAccess);
        await expect(
          target.getPendingAccess({
            authPayload: new AuthPayload(),
            chainId: chain.chainId,
            safeAddress: safe.address,
          }),
        ).resolves.toBe(anonymousAccess);
        expect(loggingService.info).not.toHaveBeenCalled();
      },
    );

    it('returns public for mode off', async () => {
      const { safe } = setupMode('off');

      await expect(
        target.getPendingAccess({
          authPayload: new AuthPayload(),
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toBe('public');
    });

    it('returns public without a registry call when enforcement is off', async () => {
      initTarget('off');
      const { safe } = setupMode('shared');

      await expect(
        target.getPendingAccess({
          authPayload: new AuthPayload(),
          chainId: chain.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toBe('public');
      expect(transactionApi.getPrivateQueueMode).not.toHaveBeenCalled();
    });
  });

  describe('assertCanWrite', () => {
    function setupMode(mode: 'off' | 'links' | 'shared'): {
      safeAddress: Address;
      owner: AuthPayload;
    } {
      const safe = safeBuilder().build();
      const record = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', mode)
        .build();
      transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));
      safeRepository.getSafe.mockResolvedValue(safe);
      const owner = new AuthPayload(
        authPayloadDtoBuilder().with('signer_address', safe.owners[0]).build(),
      );
      return { safeAddress: safe.address, owner };
    }

    it('refuses an owner in links', async () => {
      const { safeAddress, owner } = setupMode('links');

      await expect(
        target.assertCanWrite({
          authPayload: owner,
          chainId: chain.chainId,
          safeAddress,
          route: 'propose',
        }),
      ).rejects.toThrow('Public proposals are disabled for this Safe');
    });

    it('refuses an anonymous caller in shared', async () => {
      const { safeAddress } = setupMode('shared');

      await expect(
        target.assertCanWrite({
          authPayload: new AuthPayload(),
          chainId: chain.chainId,
          safeAddress,
          route: 'propose',
        }),
      ).rejects.toThrow('Sign in as an owner of this Safe');
    });

    it('allows an owner in shared', async () => {
      const { safeAddress, owner } = setupMode('shared');

      await expect(
        target.assertCanWrite({
          authPayload: owner,
          chainId: chain.chainId,
          safeAddress,
          route: 'propose',
        }),
      ).resolves.toBe('owner');
    });

    it('allows anyone in off', async () => {
      const { safeAddress } = setupMode('off');

      await expect(
        target.assertCanWrite({
          authPayload: new AuthPayload(),
          chainId: chain.chainId,
          safeAddress,
          route: 'propose',
        }),
      ).resolves.toBe('public');
    });

    it('logs instead of refusing in log mode', async () => {
      initTarget('log');
      const { safeAddress } = setupMode('links');

      await expect(
        target.assertCanWrite({
          authPayload: new AuthPayload(),
          chainId: chain.chainId,
          safeAddress,
          route: 'propose',
        }),
      ).resolves.toBe('would_hide');
      expect(loggingService.info).toHaveBeenCalledWith({
        type: 'private_queue_would_refuse',
        chainId: chain.chainId,
        safe: safeAddress,
        route: 'propose',
        count: 1,
      });
    });
  });

  describe('for a route caller', () => {
    function setupMode(mode: 'off' | 'links' | 'shared'): {
      safe: Safe;
      owner: PrivateQueueCaller;
      anonymous: PrivateQueueCaller;
    } {
      const safe = safeBuilder().with('nonce', 5).build();
      const record = privateQueueModeRecordBuilder()
        .with('address', safe.address)
        .with('mode', mode)
        .build();
      transactionApi.getPrivateQueueMode.mockResolvedValue(rawify(record));
      safeRepository.getSafe.mockResolvedValue(safe);
      const owner = new AuthPayload(
        authPayloadDtoBuilder().with('signer_address', safe.owners[0]).build(),
      );
      return {
        safe,
        owner: { authPayload: owner, setPrivateCacheHeaders: jest.fn() },
        anonymous: {
          authPayload: new AuthPayload(),
          setPrivateCacheHeaders: jest.fn(),
        },
      };
    }

    describe('getCallerAccess', () => {
      it('sets the private cache headers for a private Safe', async () => {
        const { safe, owner, anonymous } = setupMode('shared');

        for (const caller of [owner, anonymous]) {
          await target.getCallerAccess({
            caller,
            chainId: chain.chainId,
            safeAddress: safe.address,
          });
          expect(caller.setPrivateCacheHeaders).toHaveBeenCalledTimes(1);
        }
      });

      it('keeps the cache headers for a public Safe', async () => {
        const { safe, anonymous } = setupMode('off');

        await expect(
          target.getCallerAccess({
            caller: anonymous,
            chainId: chain.chainId,
            safeAddress: safe.address,
          }),
        ).resolves.toBe('public');
        expect(anonymous.setPrivateCacheHeaders).not.toHaveBeenCalled();
      });
    });

    describe('getNonces', () => {
      it('recommends the Safe nonce without reading the queue when hidden', async () => {
        const { safe, anonymous } = setupMode('links');

        await expect(
          target.getNonces({
            caller: anonymous,
            chainId: chain.chainId,
            safeAddress: safe.address,
            route: 'nonces',
          }),
        ).resolves.toEqual({ currentNonce: 5, recommendedNonce: 5 });
        expect(safeRepository.getNonces).not.toHaveBeenCalled();
      });

      it('returns the nonces of the queue for an owner', async () => {
        const { safe, owner } = setupMode('shared');
        safeRepository.getNonces.mockResolvedValue({
          currentNonce: 5,
          recommendedNonce: 8,
        });

        await expect(
          target.getNonces({
            caller: owner,
            chainId: chain.chainId,
            safeAddress: safe.address,
            route: 'nonces',
          }),
        ).resolves.toEqual({ currentNonce: 5, recommendedNonce: 8 });
      });

      it('logs the queued nonces in log mode', async () => {
        initTarget('log');
        const { safe, anonymous } = setupMode('shared');
        safeRepository.getNonces.mockResolvedValue({
          currentNonce: 5,
          recommendedNonce: 8,
        });

        await expect(
          target.getNonces({
            caller: anonymous,
            chainId: chain.chainId,
            safeAddress: safe.address,
            route: 'nonces',
          }),
        ).resolves.toEqual({ currentNonce: 5, recommendedNonce: 8 });
        expect(loggingService.info).toHaveBeenCalledWith({
          type: 'private_queue_would_hide',
          chainId: chain.chainId,
          safe: safe.address,
          route: 'nonces',
          count: 3,
        });
      });
    });

    describe('getQueueSummary', () => {
      it('returns an empty summary without reading the queue when hidden', async () => {
        const { safe } = setupMode('shared');

        await expect(
          target.getQueueSummary({
            chainId: chain.chainId,
            safe,
            access: 'hidden',
            route: 'safes',
          }),
        ).resolves.toEqual({ count: 0, results: null });
        expect(safeRepository.getTransactionQueue).not.toHaveBeenCalled();
      });

      it.each(['public' as const, 'owner' as const])(
        'returns the queue for %s access',
        async (access) => {
          const { safe } = setupMode('shared');
          const transactions = [multisigTransactionBuilder().build()];
          safeRepository.getTransactionQueue.mockResolvedValue(
            pageBuilder<MultisigTransaction>()
              .with('count', 1)
              .with('results', transactions)
              .build(),
          );

          await expect(
            target.getQueueSummary({
              chainId: chain.chainId,
              safe,
              access,
              route: 'safes',
            }),
          ).resolves.toEqual({ count: 1, results: transactions });
          expect(loggingService.info).not.toHaveBeenCalled();
        },
      );

      it('logs the queue size for would_hide access', async () => {
        const { safe } = setupMode('shared');
        safeRepository.getTransactionQueue.mockResolvedValue(
          pageBuilder<MultisigTransaction>()
            .with('count', 2)
            .with('results', [])
            .build(),
        );

        await target.getQueueSummary({
          chainId: chain.chainId,
          safe,
          access: 'would_hide',
          route: 'safes',
        });

        expect(loggingService.info).toHaveBeenCalledWith({
          type: 'private_queue_would_hide',
          chainId: chain.chainId,
          safe: safe.address,
          route: 'safes',
          count: 2,
        });
      });
    });

    describe('assertCallerCanWriteMessages', () => {
      it.each(['links' as const, 'shared' as const])(
        'allows an owner and refuses an anonymous caller in %s',
        async (mode) => {
          const { safe, owner, anonymous } = setupMode(mode);
          const args = {
            chainId: chain.chainId,
            safeAddress: safe.address,
            route: 'messages',
          };

          await expect(
            target.assertCallerCanWriteMessages({ ...args, caller: owner }),
          ).resolves.toBe('owner');
          await expect(
            target.assertCallerCanWriteMessages({ ...args, caller: anonymous }),
          ).rejects.toThrow('Sign in as an owner of this Safe');
        },
      );

      it('logs instead of refusing in log mode', async () => {
        initTarget('log');
        const { safe, anonymous } = setupMode('links');

        await expect(
          target.assertCallerCanWriteMessages({
            caller: anonymous,
            chainId: chain.chainId,
            safeAddress: safe.address,
            route: 'messages',
          }),
        ).resolves.toBe('would_hide');
        expect(loggingService.info).toHaveBeenCalledWith({
          type: 'private_queue_would_refuse',
          chainId: chain.chainId,
          safe: safe.address,
          route: 'messages',
          count: 1,
        });
      });
    });

    describe('assertCallerCanWrite', () => {
      it('sets the private cache headers for an owner write', async () => {
        const { safe, owner } = setupMode('shared');

        await expect(
          target.assertCallerCanWrite({
            caller: owner,
            chainId: chain.chainId,
            safeAddress: safe.address,
            route: 'messages',
          }),
        ).resolves.toBe('owner');
        expect(owner.setPrivateCacheHeaders).toHaveBeenCalledTimes(1);
      });
    });
  });
});
