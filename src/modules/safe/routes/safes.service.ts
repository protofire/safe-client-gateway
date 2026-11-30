import { Inject, Injectable } from '@nestjs/common';
import max from 'lodash/max';
import semver from 'semver';
import { IChainsRepository } from '@/modules/chains/domain/chains.repository.interface';
import { Singleton } from '@/modules/chains/domain/entities/singleton.entity';
import { MessagesRepository } from '@/modules/messages/domain/messages.repository';
import { IMessagesRepository } from '@/modules/messages/domain/messages.repository.interface';
import { ModuleTransaction } from '@/modules/safe/domain/entities/module-transaction.entity';
import { MultisigTransaction } from '@/modules/safe/domain/entities/multisig-transaction.entity';
import { Safe } from '@/modules/safe/domain/entities/safe.entity';
import { Transfer } from '@/modules/safe/domain/entities/transfer.entity';
import { ISafeRepository } from '@/modules/safe/domain/safe.repository.interface';
import { AddressInfoHelper } from '@/routes/common/address-info/address-info.helper';
import { NULL_ADDRESS } from '@/routes/common/constants';
import { AddressInfo } from '@/routes/common/entities/address-info.entity';
import {
  MasterCopyVersionState,
  SafeState,
} from '@/modules/safe/routes/entities/safe-info.entity';
import { SafeNonces } from '@/modules/safe/routes/entities/nonces.entity';
import { Page } from '@/domain/entities/page.entity';
import { IBalancesRepository } from '@/modules/balances/domain/balances.repository.interface';
import { getNumberString } from '@/domain/common/utils/utils';
import { SafeOverview } from '@/modules/safe/routes/entities/safe-overview.entity';
import { IConfigurationService } from '@/config/configuration.service.interface';
import { LoggingService, ILoggingService } from '@/logging/logging.interface';
import { asError } from '@/logging/utils';
import { Caip10Addresses } from '@/modules/safe/routes/entities/caip-10-addresses.entity';
import type { Address } from 'viem';
import type { PrivateQueueCaller } from '@/modules/private-queue/routes/entities/private-queue-caller.entity';
import {
  type PendingAccess,
  PrivateQueueAccessService,
} from '@/modules/private-queue/routes/private-queue-access.service';

/**
 * Route names used in the private queue logs.
 */
const PrivateQueueRoute = {
  Safe: 'safes/:safeAddress',
  Nonces: 'safes/:safeAddress/nonces',
  Overview: 'safes',
} as const;

@Injectable()
export class SafesService {
  private readonly maxOverviews: number;

  constructor(
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
    private readonly addressInfoHelper: AddressInfoHelper,
    @Inject(IMessagesRepository)
    private readonly messagesRepository: MessagesRepository,
    @Inject(IBalancesRepository)
    private readonly balancesRepository: IBalancesRepository,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    private readonly privateQueueAccessService: PrivateQueueAccessService,
  ) {
    this.maxOverviews = configurationService.getOrThrow(
      'mappings.safe.maxOverviews',
    );
  }

  async getSafeInfo(args: {
    chainId: string;
    safeAddress: Address;
    caller: PrivateQueueCaller;
  }): Promise<SafeState> {
    const [safe, { recommendedMasterCopyVersion }, supportedSingletons] =
      await Promise.all([
        this.safeRepository.getSafe({
          chainId: args.chainId,
          address: args.safeAddress,
        }),
        this.chainsRepository.getChain(args.chainId),
        this.chainsRepository.getSingletons(args.chainId),
      ]);
    const access = await this.privateQueueAccessService.getCallerAccess({
      caller: args.caller,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    const isQueueHidden = access === 'hidden';

    const versionState = this.computeVersionState(
      safe,
      recommendedMasterCopyVersion,
      supportedSingletons,
    );

    const [
      masterCopyInfo,
      fallbackHandlerInfo,
      guardInfo,
      collectiblesTag,
      queuedTransactionTag,
      transactionHistoryTag,
      messagesTag,
    ] = await Promise.all([
      this.addressInfoHelper.getOrDefault(args.chainId, safe.masterCopy, [
        'CONTRACT',
      ]),
      safe.fallbackHandler === NULL_ADDRESS
        ? Promise.resolve(null)
        : this.addressInfoHelper.getOrDefault(
            args.chainId,
            safe.fallbackHandler,
            ['CONTRACT'],
          ),
      safe.guard === NULL_ADDRESS
        ? Promise.resolve(null)
        : this.addressInfoHelper.getOrDefault(args.chainId, safe.guard, [
            'CONTRACT',
          ]),
      this.getCollectiblesTag(args.chainId, args.safeAddress),
      isQueueHidden
        ? Promise.resolve(null)
        : this.getQueuedTransactionTag({ chainId: args.chainId, safe, access }),
      this.getTxHistoryTagDate(args.chainId, args.safeAddress),
      // Messages of a private Safe are hidden like its queue
      isQueueHidden
        ? Promise.resolve(null)
        : this.modifiedMessageTag(args.chainId, args.safeAddress),
    ]);

    let moduleAddressesInfo: Array<AddressInfo> | null = null;
    if (safe.modules) {
      const moduleInfoCollection: Array<AddressInfo> =
        await this.addressInfoHelper.getCollection(args.chainId, safe.modules, [
          'CONTRACT',
        ]);
      moduleAddressesInfo =
        moduleInfoCollection.length == 0 ? null : moduleInfoCollection;
    }

    return new SafeState(
      new AddressInfo(safe.address),
      args.chainId,
      safe.nonce,
      safe.threshold,
      safe.owners.map((ownerAddress) => new AddressInfo(ownerAddress)),
      masterCopyInfo,
      versionState,
      this.toUnixTimestampInSecondsOrNull(collectiblesTag),
      this.toUnixTimestampInSecondsOrNull(
        // The queue looks empty: its tag is the one of the history
        isQueueHidden ? transactionHistoryTag : queuedTransactionTag,
      ),
      this.toUnixTimestampInSecondsOrNull(transactionHistoryTag),
      this.toUnixTimestampInSecondsOrNull(messagesTag),
      moduleAddressesInfo,
      fallbackHandlerInfo,
      guardInfo,
      safe.version,
    );
  }

  async getSafeOverview(args: {
    currency: string;
    addresses: Caip10Addresses;
    trusted: boolean;
    excludeSpam: boolean;
    walletAddress?: Address;
    caller: PrivateQueueCaller;
  }): Promise<Array<SafeOverview>> {
    const limitedSafes = args.addresses.slice(0, this.maxOverviews);

    const settledOverviews = await Promise.allSettled(
      limitedSafes.map(async ({ chainId, address }) => {
        const chain = await this.chainsRepository.getChain(chainId);
        const access = await this.privateQueueAccessService.getCallerAccess({
          caller: args.caller,
          chainId,
          safeAddress: address,
        });
        const [safe, balances] = await Promise.all([
          this.safeRepository.getSafe({
            chainId,
            address,
          }),
          this.balancesRepository.getBalances({
            chain,
            safeAddress: address,
            trusted: args.trusted,
            fiatCode: args.currency,
            excludeSpam: args.excludeSpam,
          }),
        ]);
        const queue = await this.privateQueueAccessService.getQueueSummary({
          chainId,
          safe,
          access,
          route: PrivateQueueRoute.Overview,
        });

        const fiatBalance = balances
          .filter((b) => b.fiatBalance !== null)
          .reduce((acc, b) => acc + Number(b.fiatBalance), 0);

        const awaitingConfirmation =
          args.walletAddress && queue.results
            ? this.computeAwaitingConfirmation({
                transactions: queue.results,
                walletAddress: args.walletAddress,
              })
            : null;

        return new SafeOverview(
          new AddressInfo(safe.address),
          chainId,
          safe.threshold,
          safe.owners.map((ownerAddress) => new AddressInfo(ownerAddress)),
          getNumberString(fiatBalance),
          queue.count,
          awaitingConfirmation,
        );
      }),
    );

    const safeOverviews: Array<SafeOverview> = [];

    for (const safeOverview of settledOverviews) {
      if (safeOverview.status === 'rejected') {
        this.loggingService.warn(
          `Error while getting Safe overview: ${asError(safeOverview.reason)} `,
        );
      } else if (safeOverview.status === 'fulfilled') {
        safeOverviews.push(safeOverview.value);
      }
    }

    return safeOverviews;
  }

  public async getNonces(args: {
    chainId: string;
    safeAddress: Address;
    caller: PrivateQueueCaller;
  }): Promise<SafeNonces> {
    const nonce = await this.privateQueueAccessService.getNonces({
      ...args,
      route: PrivateQueueRoute.Nonces,
    });
    return new SafeNonces(nonce);
  }

  private computeAwaitingConfirmation(args: {
    transactions: Array<MultisigTransaction>;
    walletAddress: Address;
  }): number {
    return args.transactions.reduce(
      (acc, { confirmationsRequired, confirmations }) => {
        const isConfirmed =
          !!confirmations && confirmations.length >= confirmationsRequired;
        const isSignable =
          !isConfirmed &&
          !confirmations?.some((confirmation) => {
            return confirmation.owner === args.walletAddress;
          });
        if (isSignable) {
          acc++;
        }
        return acc;
      },
      0,
    );
  }

  private toUnixTimestampInSecondsOrNull(date: Date | null): string | null {
    return date ? Math.floor(date.valueOf() / 1000).toString() : null;
  }

  private async getCollectiblesTag(
    chainId: string,
    safeAddress: Address,
  ): Promise<Date | null> {
    const lastCollectibleTransfer = await this.safeRepository
      .getCollectibleTransfers({
        chainId,
        safeAddress,
        limit: 1,
        offset: 0,
      })
      .catch(() => null);

    return lastCollectibleTransfer?.results[0]?.executionDate ?? null;
  }

  private async getQueuedTransactionTag(args: {
    chainId: string;
    safe: Safe;
    access: PendingAccess;
  }): Promise<Date | null> {
    const lastQueuedTransaction = await this.safeRepository
      .getTransactionQueueByModified({
        chainId: args.chainId,
        safe: args.safe,
        limit: 1,
      })
      .catch(() => null);

    if (args.access === 'would_hide' && lastQueuedTransaction?.count) {
      this.privateQueueAccessService.logWouldHide({
        chainId: args.chainId,
        safeAddress: args.safe.address,
        route: PrivateQueueRoute.Safe,
        count: lastQueuedTransaction.count,
      });
    }

    return lastQueuedTransaction?.results[0]?.modified ?? null;
  }

  /**
   * Gets the txHistoryTag date, i.e. the modification/submission/execution date for
   * the most recent transaction (multisig, module, transfer) associated to the {@link safeAddress}
   *
   * For multisig transactions, 'modified' (or 'submissionDate' if absent) is taken.
   * For module transactions and transfers, 'executionDate' is taken.
   *
   * @param chainId - chain id to use
   * @param safeAddress - the address of the target Safe
   * @returns {@link Date} the modification/submission/execution date for the most recent transaction
   */
  private async getTxHistoryTagDate(
    chainId: string,
    safeAddress: Address,
  ): Promise<Date | null> {
    const txPages = await Promise.allSettled([
      this.safeRepository.getMultisigTransactions({
        chainId,
        safeAddress,
        limit: 1,
        executed: true,
      }),
      this.safeRepository.getModuleTransactions({
        chainId,
        safeAddress,
        limit: 1,
      }),
      this.safeRepository.getTransfers({
        chainId,
        safeAddress,
        limit: 1,
      }),
    ]);

    const dates = txPages
      .filter(
        (
          page,
        ): page is
          | PromiseFulfilledResult<Page<MultisigTransaction>>
          | PromiseFulfilledResult<Page<ModuleTransaction>>
          | PromiseFulfilledResult<Page<Transfer>> =>
          page.status === 'fulfilled',
      )
      .flatMap(
        ({
          value,
        }): Array<MultisigTransaction | ModuleTransaction | Transfer> =>
          value.results,
      )
      .map((tx) => {
        const isMultisig = 'safeTxHash' in tx && tx.safeTxHash !== undefined;
        return isMultisig
          ? (tx.modified ?? tx.submissionDate)
          : tx.executionDate;
      });

    return max(dates) ?? null;
  }

  private async modifiedMessageTag(
    chainId: string,
    safeAddress: Address,
  ): Promise<Date | null> {
    const messages = await this.messagesRepository.getMessagesBySafe({
      chainId,
      safeAddress,
    });

    if (messages.results.length === 0) {
      return null;
    }

    const sortedMessages = messages.results.sort((m1, m2) => {
      return m2.modified.getTime() - m1.modified.getTime();
    });

    return sortedMessages[0].modified;
  }

  private computeVersionState(
    safe: Safe,
    recommendedMasterCopyVersion: string,
    supportedSingletons: Array<Singleton>,
  ): MasterCopyVersionState {
    // If the safe version is null we return UNKNOWN
    if (safe.version === null) return MasterCopyVersionState.UNKNOWN;
    // If the safe version or the recommended safe version is not valid we return UNKNOWN
    if (!semver.valid(safe.version)) return MasterCopyVersionState.UNKNOWN;
    if (!semver.valid(recommendedMasterCopyVersion))
      return MasterCopyVersionState.UNKNOWN;
    // If the singleton of this safe is not part of the collection
    // of the supported singletons we return UNKNOWN
    if (
      supportedSingletons.every(
        (singleton) => singleton.address !== safe.masterCopy,
      )
    )
      return MasterCopyVersionState.UNKNOWN;

    // If the safe version is lower than the recommended safe version
    // we return it as outdated
    if (semver.lt(safe.version, recommendedMasterCopyVersion))
      return MasterCopyVersionState.OUTDATED;

    // Else we consider that the safe is up-to-date
    return MasterCopyVersionState.UP_TO_DATE;
  }
}
