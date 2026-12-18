import { FakeCacheService } from '@/datasources/cache/__tests__/fake.cache.service';
import type { IBalancesRepository } from '@/modules/balances/domain/balances.repository.interface';
import type { IBlockchainRepository } from '@/modules/blockchain/domain/blockchain.repository.interface';
import type { IChainsRepository } from '@/modules/chains/domain/chains.repository.interface';
import type { ICollectiblesRepository } from '@/modules/collectibles/domain/collectibles.repository.interface';
import type { IDelegatesV2Repository } from '@/modules/delegate/domain/v2/delegates.v2.repository.interface';
import type { EarnRepository } from '@/modules/earn/domain/earn.repository';
import { EventCacheHelper } from '@/modules/hooks/domain/helpers/event-cache.helper';
import { privateQueueUpdatedEventBuilder } from '@/modules/hooks/routes/entities/__tests__/private-queue-updated.builder';
import type { IMessagesRepository } from '@/modules/messages/domain/messages.repository.interface';
import type { IPrivateQueueRepository } from '@/modules/private-queue/domain/private-queue.repository.interface';
import type { ISafeAppsRepository } from '@/modules/safe-apps/domain/safe-apps.repository.interface';
import type { ISafeRepository } from '@/modules/safe/domain/safe.repository.interface';
import type { IStakingRepositoryWithRewardsFee } from '@/modules/staking/domain/staking.repository.interface';
import type { ITransactionsRepository } from '@/modules/transactions/domain/transactions.repository.interface';
import type { ILoggingService } from '@/logging/logging.interface';

const balancesRepository = {
  clearBalances: jest.fn(),
} as jest.MockedObjectDeep<IBalancesRepository>;
const blockchainRepository = {} as jest.MockedObjectDeep<IBlockchainRepository>;
const chainsRepository = {
  isSupportedChain: jest.fn(),
} as jest.MockedObjectDeep<IChainsRepository>;
const collectiblesRepository = {
  clearCollectibles: jest.fn(),
} as jest.MockedObjectDeep<ICollectiblesRepository>;
const delegatesRepository = {} as jest.MockedObjectDeep<IDelegatesV2Repository>;
const messagesRepository = {
  clearMessagesBySafe: jest.fn(),
  clearMessagesByHash: jest.fn(),
} as jest.MockedObjectDeep<IMessagesRepository>;
const safeAppsRepository = {} as jest.MockedObjectDeep<ISafeAppsRepository>;
const safeRepository = {
  clearSafe: jest.fn(),
  clearMultisigTransactions: jest.fn(),
  clearMultisigTransaction: jest.fn(),
  clearAllExecutedTransactions: jest.fn(),
  clearTransfers: jest.fn(),
} as jest.MockedObjectDeep<ISafeRepository>;
const stakingRepository =
  {} as jest.MockedObjectDeep<IStakingRepositoryWithRewardsFee>;
const earnRepository = {} as jest.MockedObjectDeep<EarnRepository>;
const transactionsRepository =
  {} as jest.MockedObjectDeep<ITransactionsRepository>;
const loggingService = {
  info: jest.fn(),
  warn: jest.fn(),
} as jest.MockedObjectDeep<ILoggingService>;
const privateQueueRepository = {
  clearMode: jest.fn(),
} as jest.MockedObjectDeep<IPrivateQueueRepository>;

describe('EventCacheHelper', () => {
  let target: EventCacheHelper;

  beforeEach(() => {
    jest.resetAllMocks();
    target = new EventCacheHelper(
      balancesRepository,
      blockchainRepository,
      chainsRepository,
      collectiblesRepository,
      delegatesRepository,
      messagesRepository,
      safeAppsRepository,
      safeRepository,
      stakingRepository,
      earnRepository,
      transactionsRepository,
      loggingService,
      new FakeCacheService(),
      privateQueueRepository,
    );
  });

  it('PRIVATE_QUEUE_UPDATED clears Safe caches', async () => {
    const event = privateQueueUpdatedEventBuilder().build();

    await target.onEventClearCache(event);

    expect(safeRepository.clearMultisigTransactions).toHaveBeenCalledWith({
      chainId: event.chainId,
      safeAddress: event.address,
    });
    expect(safeRepository.clearSafe).toHaveBeenCalledWith({
      chainId: event.chainId,
      address: event.address,
    });
    expect(privateQueueRepository.clearMode).toHaveBeenCalledWith({
      chainId: event.chainId,
      safeAddress: event.address,
    });
    expect(messagesRepository.clearMessagesBySafe).toHaveBeenCalledWith({
      chainId: event.chainId,
      safeAddress: event.address,
    });
    // The event carries no safeTxHash or messageHash
    expect(safeRepository.clearMultisigTransaction).not.toHaveBeenCalled();
    expect(messagesRepository.clearMessagesByHash).not.toHaveBeenCalled();
  });

  it('PRIVATE_QUEUE_UPDATED is logged without transaction data', () => {
    const event = privateQueueUpdatedEventBuilder().build();

    target.onEventLog(event);

    expect(loggingService.info).toHaveBeenCalledWith({
      type: 'hook',
      event_type: 'PRIVATE_QUEUE_UPDATED',
      address: event.address,
      chain_id: event.chainId,
    });
  });
});
