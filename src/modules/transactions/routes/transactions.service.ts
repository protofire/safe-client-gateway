import {
  BadRequestException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { MultisigTransaction as DomainMultisigTransaction } from '@/modules/safe/domain/entities/multisig-transaction.entity';
import { SafeRepository } from '@/modules/safe/domain/safe.repository';
import { ISafeRepository } from '@/modules/safe/domain/safe.repository.interface';
import { AddConfirmationDto } from '@/modules/transactions/domain/entities/add-confirmation.dto.entity';
import { ProposeTransactionDto } from '@/modules/transactions/domain/entities/propose-transaction.dto.entity';
import { Page } from '@/routes/common/entities/page.entity';
import {
  buildNextPageURL,
  buildPreviousPageURL,
  cursorUrlFromLimitAndOffset,
  PaginationData,
} from '@/routes/common/pagination/pagination.data';
import {
  MODULE_TRANSACTION_PREFIX,
  MULTISIG_TRANSACTION_PREFIX,
  TRANSACTION_ID_SEPARATOR,
  TRANSFER_PREFIX,
} from '@/modules/transactions/routes/constants';
import { ConflictType } from '@/modules/transactions/routes/entities/conflict-type.entity';
import { CreationTransaction } from '@/modules/transactions/routes/entities/creation-transaction.entity';
import { IncomingTransfer } from '@/modules/transactions/routes/entities/incoming-transfer.entity';
import { ModuleTransaction } from '@/modules/transactions/routes/entities/module-transaction.entity';
import { MultisigTransaction } from '@/modules/transactions/routes/entities/multisig-transaction.entity';
import { PreviewTransactionDto } from '@/modules/transactions/routes/entities/preview-transaction.dto.entity';
import { QueuedItem } from '@/modules/transactions/routes/entities/queued-item.entity';
import { TransactionDetails } from '@/modules/transactions/routes/entities/transaction-details/transaction-details.entity';
import { TransactionItemPage } from '@/modules/transactions/routes/entities/transaction-item-page.entity';
import { TransactionPreview } from '@/modules/transactions/routes/entities/transaction-preview.entity';
import { ModuleTransactionDetailsMapper } from '@/modules/transactions/routes/mappers/module-transactions/module-transaction-details.mapper';
import { ModuleTransactionMapper } from '@/modules/transactions/routes/mappers/module-transactions/module-transaction.mapper';
import { MultisigTransactionDetailsMapper } from '@/modules/transactions/routes/mappers/multisig-transactions/multisig-transaction-details.mapper';
import { MultisigTransactionMapper } from '@/modules/transactions/routes/mappers/multisig-transactions/multisig-transaction.mapper';
import { QueuedItemsMapper } from '@/modules/transactions/routes/mappers/queued-items/queued-items.mapper';
import { TransactionPreviewMapper } from '@/modules/transactions/routes/mappers/transaction-preview.mapper';
import { TransactionsHistoryMapper } from '@/modules/transactions/routes/mappers/transactions-history.mapper';
import { TransferDetailsMapper } from '@/modules/transactions/routes/mappers/transfers/transfer-details.mapper';
import { TransferMapper } from '@/modules/transactions/routes/mappers/transfers/transfer.mapper';
import {
  getAddress,
  isAddress,
  isAddressEqual,
  parseEther,
  parseUnits,
} from 'viem';
import { LoggingService, ILoggingService } from '@/logging/logging.interface';
import { MultisigTransactionNoteMapper } from '@/modules/transactions/routes/mappers/multisig-transactions/multisig-transaction-note.mapper';
import { LogType } from '@/domain/common/entities/log-type.entity';
import { TXSMultisigTransaction } from '@/modules/transactions/routes/entities/txs-multisig-transaction.entity';
import { TXSMultisigTransactionPage } from '@/modules/transactions/routes/entities/txs-multisig-transaction-page.entity';
import { TXSCreationTransaction } from '@/modules/transactions/routes/entities/txs-creation-transaction.entity';
import { ITokenRepository } from '@/modules/tokens/domain/token.repository.interface';
import { IConfigurationService } from '@/config/configuration.service.interface';
import { IDataDecoderRepository } from '@/modules/data-decoder/domain/v2/data-decoder.repository.interface';
import type { Address } from 'viem';
import { DataSourceError } from '@/domain/errors/data-source.error';
import type { PrivateQueueCaller } from '@/modules/private-queue/routes/entities/private-queue-caller.entity';
import {
  hiddenNotFoundError,
  type PendingAccess,
  PrivateQueueAccessService,
} from '@/modules/private-queue/routes/private-queue-access.service';

/**
 * Route names used in the private queue logs.
 */
const PrivateQueueRoute = {
  Details: 'transactions/:id',
  RawDetails: 'multisig-transactions/:safeTxHash/raw',
  MultisigTransactions: 'multisig-transactions',
  RawMultisigTransactions: 'multisig-transactions/raw',
  Delete: 'transactions/:safeTxHash',
  Confirmations: 'transactions/:safeTxHash/confirmations',
  Queued: 'transactions/queued',
  Propose: 'transactions/propose',
} as const;

@Injectable()
export class TransactionsService {
  private readonly isFilterValueParsingEnabled: boolean;

  constructor(
    @Inject(ISafeRepository) private readonly safeRepository: SafeRepository,
    @Inject(IDataDecoderRepository)
    private readonly dataDecoderRepository: IDataDecoderRepository,
    private readonly multisigTransactionMapper: MultisigTransactionMapper,
    private readonly transferMapper: TransferMapper,
    private readonly moduleTransactionMapper: ModuleTransactionMapper,
    private readonly queuedItemsMapper: QueuedItemsMapper,
    private readonly transactionsHistoryMapper: TransactionsHistoryMapper,
    private readonly transactionPreviewMapper: TransactionPreviewMapper,
    private readonly moduleTransactionDetailsMapper: ModuleTransactionDetailsMapper,
    private readonly multisigTransactionDetailsMapper: MultisigTransactionDetailsMapper,
    private readonly multisigTransactionNoteMapper: MultisigTransactionNoteMapper,
    private readonly transferDetailsMapper: TransferDetailsMapper,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    @Inject(ITokenRepository)
    private readonly tokenRepository: ITokenRepository,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    private readonly privateQueueAccessService: PrivateQueueAccessService,
  ) {
    this.isFilterValueParsingEnabled = this.configurationService.getOrThrow(
      'features.filterValueParsing',
    );
  }

  async getById(args: {
    chainId: string;
    txId: string;
    caller: PrivateQueueCaller;
  }): Promise<TransactionDetails> {
    const [txType, safeAddress, id] = args.txId.split(TRANSACTION_ID_SEPARATOR);

    switch (txType) {
      case MODULE_TRANSACTION_PREFIX: {
        const tx = await this.safeRepository.getModuleTransaction({
          chainId: args.chainId,
          moduleTransactionId: id,
        });
        const dataDecoded =
          await this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: tx,
          });
        return this.moduleTransactionDetailsMapper.mapDetails(
          args.chainId,
          tx,
          dataDecoded,
        );
      }

      case TRANSFER_PREFIX: {
        if (!isAddress(safeAddress)) {
          throw new BadRequestException('Invalid transaction ID');
        }

        const [transfer, safe] = await Promise.all([
          this.safeRepository.getTransfer({
            chainId: args.chainId,
            transferId: id,
          }),
          this.safeRepository.getSafe({
            chainId: args.chainId,
            // We can't checksum outside of case as some IDs don't contain addresses
            address: getAddress(safeAddress),
          }),
        ]);
        return this.transferDetailsMapper.mapDetails(
          args.chainId,
          transfer,
          safe,
        );
      }

      case MULTISIG_TRANSACTION_PREFIX: {
        if (!isAddress(safeAddress)) {
          throw new BadRequestException('Invalid transaction ID');
        }

        // The Safe of the transaction decides its visibility, not the ID
        const { transaction: tx, access } =
          await this.getMultisigTransactionForCaller({
            chainId: args.chainId,
            safeTxHash: id,
            caller: args.caller,
            route: PrivateQueueRoute.Details,
          });
        const safe = await this.safeRepository.getSafe({
          chainId: args.chainId,
          // We can't checksum outside of case as some IDs don't contain addresses
          address: getAddress(safeAddress),
        });

        if (!isAddressEqual(tx.safe, safe.address)) {
          throw new BadRequestException('Invalid transaction ID');
        }

        const dataDecoded =
          await this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: tx,
          });

        return this.multisigTransactionDetailsMapper.mapDetails(
          args.chainId,
          tx,
          safe,
          dataDecoded,
          { hidePending: access === 'hidden' },
        );
      }

      // txId is safeTxHash
      default: {
        const { transaction: tx, access } =
          await this.getMultisigTransactionForCaller({
            chainId: args.chainId,
            safeTxHash: args.txId,
            caller: args.caller,
            route: PrivateQueueRoute.Details,
          });
        const [safe, dataDecoded] = await Promise.all([
          this.safeRepository.getSafe({
            chainId: args.chainId,
            address: tx.safe,
          }),
          this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: tx,
          }),
        ]);
        return this.multisigTransactionDetailsMapper.mapDetails(
          args.chainId,
          tx,
          safe,
          dataDecoded,
          { hidePending: access === 'hidden' },
        );
      }
    }
  }

  async getDomainMultisigTransactionBySafeTxHash(args: {
    chainId: string;
    safeTxHash: string;
    caller: PrivateQueueCaller;
  }): Promise<TXSMultisigTransaction> {
    const route = PrivateQueueRoute.RawDetails;
    const tx = await this.safeRepository
      .getMultiSigTransactionWithNoCache({
        chainId: args.chainId,
        safeTransactionHash: args.safeTxHash,
      })
      .catch(async (error: unknown) => {
        // A transaction failing verification is still not found when hidden
        if (!this.isNotFound(error)) {
          await this.getMultisigTransactionAccess({ ...args, route });
        }
        throw this.withHiddenNotFoundHeaders(error, args.caller);
      });
    await this.getTransactionAccess({ ...args, transaction: tx, route });
    const dataDecoded =
      await this.dataDecoderRepository.getTransactionDataDecoded({
        chainId: args.chainId,
        transaction: tx,
      });
    return new TXSMultisigTransaction({ ...tx, dataDecoded });
  }

  async getMultisigTransactions(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    paginationData: PaginationData;
    safeAddress: Address;
    executionDateGte?: string;
    executionDateLte?: string;
    to?: Address;
    value?: string;
    nonce?: string;
    executed?: boolean;
    caller: PrivateQueueCaller;
  }): Promise<Partial<Page<MultisigTransaction>>> {
    const { caller, ...filters } = args;
    const access = await this.getPendingAccess({
      caller,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    const domainTransactions =
      await this.safeRepository.getMultisigTransactions({
        ...filters,
        ...(this.isFilterValueParsingEnabled &&
          args.value && {
            value: await this.parseTokenValue({
              ...args,
              value: args.value,
            }),
          }),
        executed: access === 'hidden' ? true : args.executed,
        limit: args.paginationData.limit,
        offset: args.paginationData.offset,
      });
    this.logWouldHide({
      access,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      route: PrivateQueueRoute.MultisigTransactions,
      transactions: domainTransactions.results,
    });

    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    await this.multisigTransactionMapper.prefetchAddressInfos({
      chainId: args.chainId,
      transactions: domainTransactions.results,
    });

    const dataDecoded = await Promise.all(
      domainTransactions.results.map((domainTransaction) => {
        return this.dataDecoderRepository.getTransactionDataDecoded({
          chainId: args.chainId,
          transaction: domainTransaction,
        });
      }),
    );
    const mappedTransactions = await Promise.all(
      domainTransactions.results.map((domainTransaction, index) => {
        return this.multisigTransactionMapper.mapTransaction(
          args.chainId,
          domainTransaction,
          safeInfo,
          dataDecoded[index],
        );
      }),
    );

    const results = mappedTransactions.map((mappedTransaction) => {
      return new MultisigTransaction(mappedTransaction, ConflictType.None);
    });
    const nextURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.next,
    );
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.previous,
    );

    return {
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async getDomainMultisigTransactions(args: {
    safeAddress: Address;
    chainId: string;
    // Transaction Service parameters
    failed?: boolean;
    modified__lt?: string;
    modified__gt?: string;
    modified__lte?: string;
    modified__gte?: string;
    nonce__lt?: number;
    nonce__gt?: number;
    nonce__lte?: number;
    nonce__gte?: number;
    nonce?: number;
    safe_tx_hash?: string;
    to?: string;
    value__lt?: number;
    value__gt?: number;
    value?: number;
    executed?: boolean;
    has_confirmations?: boolean;
    trusted?: boolean;
    execution_date__gte?: string;
    execution_date__lte?: string;
    submission_date__gte?: string;
    submission_date__lte?: string;
    transaction_hash?: string;
    ordering?: string;
    limit?: number;
    offset?: number;
    caller: PrivateQueueCaller;
  }): Promise<TXSMultisigTransactionPage> {
    const { caller, ...filters } = args;
    const access = await this.getPendingAccess({
      caller,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    const page = await this.safeRepository.getMultisigTransactionsWithNoCache({
      ...filters,
      executed: access === 'hidden' ? true : args.executed,
    });
    this.logWouldHide({
      access,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      route: PrivateQueueRoute.RawMultisigTransactions,
      transactions: page.results,
    });
    return page;
  }

  async deleteTransaction(args: {
    chainId: string;
    safeTxHash: string;
    signature: string;
    caller: PrivateQueueCaller;
  }): Promise<void> {
    const { caller, ...deletion } = args;
    await this.getMultisigTransactionAccess({
      chainId: args.chainId,
      safeTxHash: args.safeTxHash,
      caller,
      route: PrivateQueueRoute.Delete,
    });
    return await this.safeRepository.deleteTransaction(deletion);
  }

  async addConfirmation(args: {
    chainId: string;
    safeTxHash: string;
    addConfirmationDto: AddConfirmationDto;
    caller: PrivateQueueCaller;
  }): Promise<TransactionDetails> {
    const { caller, ...confirmation } = args;
    const { safe: safeAddress } =
      await this.safeRepository.getMultiSigTransaction({
        chainId: args.chainId,
        safeTransactionHash: args.safeTxHash,
      });
    const access = await this.privateQueueAccessService.assertCallerCanWrite({
      caller,
      chainId: args.chainId,
      safeAddress,
      route: PrivateQueueRoute.Confirmations,
    });
    await this.safeRepository.addConfirmation(confirmation);
    const transaction = await this.readMultisigTransaction({
      chainId: args.chainId,
      safeTxHash: args.safeTxHash,
      access,
    });
    const [safe, dataDecoded] = await Promise.all([
      this.safeRepository.getSafe({
        chainId: args.chainId,
        address: transaction.safe,
      }),
      this.dataDecoderRepository.getTransactionDataDecoded({
        chainId: args.chainId,
        transaction,
      }),
    ]);

    return this.multisigTransactionDetailsMapper.mapDetails(
      args.chainId,
      transaction,
      safe,
      dataDecoded,
      { hidePending: access === 'hidden' },
    );
  }

  async getModuleTransactions(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    to?: string;
    module?: string;
    txHash?: string;
    paginationData?: PaginationData;
  }): Promise<Page<ModuleTransaction>> {
    const domainTransactions = await this.safeRepository.getModuleTransactions({
      ...args,
      limit: args.paginationData?.limit,
      offset: args.paginationData?.offset,
    });

    const results = await Promise.all(
      domainTransactions.results.map(async (domainTransaction) => {
        const dataDecoded =
          await this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: domainTransaction,
          });
        return new ModuleTransaction(
          await this.moduleTransactionMapper.mapTransaction(
            args.chainId,
            domainTransaction,
            dataDecoded,
          ),
        );
      }),
    );
    const nextURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.next,
    );
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.previous,
    );

    return {
      count: domainTransactions.count,
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async getIncomingTransfers(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    executionDateGte?: string;
    executionDateLte?: string;
    to?: Address;
    value?: string;
    tokenAddress?: Address;
    paginationData?: PaginationData;
    onlyTrusted: boolean;
  }): Promise<Partial<Page<IncomingTransfer>>> {
    const transfers = await this.safeRepository.getIncomingTransfers({
      ...args,
      ...(this.isFilterValueParsingEnabled &&
        args.value && {
          value: await this.parseTokenValue({
            ...args,
            value: args.value,
          }),
        }),
      limit: args.paginationData?.limit,
      offset: args.paginationData?.offset,
    });

    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    const results = (
      await this.transferMapper.mapTransfers({
        chainId: args.chainId,
        transfers: transfers.results,
        safe: safeInfo,
        onlyTrusted: args.onlyTrusted,
      })
    ).map((incomingTransfer) => new IncomingTransfer(incomingTransfer));

    const nextURL = cursorUrlFromLimitAndOffset(args.routeUrl, transfers.next);
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      transfers.previous,
    );

    return {
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async previewTransaction(args: {
    chainId: string;
    safeAddress: Address;
    previewTransactionDto: PreviewTransactionDto;
  }): Promise<TransactionPreview> {
    const safe = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    return this.transactionPreviewMapper.mapTransactionPreview(
      args.chainId,
      safe,
      args.previewTransactionDto,
    );
  }

  async getTransactionQueue(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    paginationData: PaginationData;
    trusted?: boolean;
    caller: PrivateQueueCaller;
  }): Promise<Page<QueuedItem>> {
    const access = await this.getPendingAccess({
      caller: args.caller,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    if (access === 'hidden') {
      return { count: 0, next: null, previous: null, results: [] };
    }
    const pagination = this.getAdjustedPaginationForQueue(args.paginationData);
    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    const transactions = await this.safeRepository.getTransactionQueue({
      chainId: args.chainId,
      safe: safeInfo,
      limit: pagination.limit,
      offset: pagination.offset,
      trusted: args.trusted,
    });
    this.logWouldHide({
      access,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      route: PrivateQueueRoute.Queued,
      transactions: transactions.results,
    });

    const nextURL = buildNextPageURL(args.routeUrl, transactions.count);
    const previousURL = buildPreviousPageURL(args.routeUrl);
    const results = await this.queuedItemsMapper.getQueuedItems(
      this.adjustTransactionsPage(transactions),
      safeInfo,
      args.chainId,
      this.getPreviousPageLastNonce(transactions, args.paginationData),
      this.getNextPageFirstNonce(transactions),
    );

    return {
      count: results.length,
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  private getAdjustedPaginationForHistory(
    paginationData: PaginationData,
  ): PaginationData {
    if (paginationData.offset > 0) {
      return new PaginationData(
        paginationData.limit + 1,
        paginationData.offset - 1,
      );
    }
    return paginationData;
  }

  async getTransactionHistory(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    paginationData: PaginationData;
    timezoneOffsetMs: number;
    onlyTrusted: boolean;
    showImitations: boolean;
    timezone?: string;
    caller: PrivateQueueCaller;
  }): Promise<TransactionItemPage> {
    // The history has no pending transactions, only the headers depend on the queue
    await this.getPendingAccess({
      caller: args.caller,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    const paginationDataAdjusted = this.getAdjustedPaginationForHistory(
      args.paginationData,
    );
    const domainTransactions = await this.safeRepository.getTransactionHistory({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      limit: paginationDataAdjusted.limit,
      offset: paginationDataAdjusted.offset,
    });
    const nextURL = buildNextPageURL(args.routeUrl, domainTransactions.count);
    const previousURL = buildPreviousPageURL(args.routeUrl);
    if (nextURL == null) {
      // If creation is not indexed, we shouldn't block the entire history
      try {
        const creationTransaction =
          await this.safeRepository.getCreationTransaction({
            chainId: args.chainId,
            safeAddress: args.safeAddress,
          });
        domainTransactions.results.push(creationTransaction);
      } catch (error) {
        this.loggingService.warn(error);
      }
    }
    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    const results = await this.transactionsHistoryMapper.mapTransactionsHistory(
      args.chainId,
      domainTransactions.results,
      safeInfo,
      args.paginationData.offset,
      args.timezoneOffsetMs,
      args.onlyTrusted,
      args.showImitations,
      args.timezone,
    );

    return {
      count: domainTransactions.count,
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async proposeTransaction(args: {
    chainId: string;
    safeAddress: Address;
    proposeTransactionDto: ProposeTransactionDto;
    caller: PrivateQueueCaller;
  }): Promise<TransactionDetails> {
    const { caller, ...proposal } = args;
    const access = await this.privateQueueAccessService.assertCallerCanWrite({
      caller,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      route: PrivateQueueRoute.Propose,
    });
    this.logProposeTx({ ...proposal, access });
    args.proposeTransactionDto.origin = this.verifyOrigin(
      args.proposeTransactionDto,
    );
    await this.safeRepository.proposeTransaction(proposal);

    const domainTransaction = await this.readMultisigTransaction({
      chainId: args.chainId,
      safeTxHash: args.proposeTransactionDto.safeTxHash,
      access,
    });
    const [safe, dataDecoded] = await Promise.all([
      this.safeRepository.getSafe({
        chainId: args.chainId,
        address: args.safeAddress,
      }),
      this.dataDecoderRepository.getTransactionDataDecoded({
        chainId: args.chainId,
        transaction: domainTransaction,
      }),
    ]);

    return this.multisigTransactionDetailsMapper.mapDetails(
      args.chainId,
      domainTransaction,
      safe,
      dataDecoded,
      { hidePending: access === 'hidden' },
    );
  }

  async getCreationTransaction(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<CreationTransaction> {
    const tx = await this.safeRepository.getCreationTransaction(args);
    const dataDecoded =
      await this.dataDecoderRepository.getTransactionDataDecoded({
        chainId: args.chainId,
        transaction: tx,
      });
    return {
      ...tx,
      dataDecoded,
    };
  }

  async getDomainCreationTransaction(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<TXSCreationTransaction> {
    const tx = await this.safeRepository.getCreationTransaction(args);
    return new TXSCreationTransaction(tx);
  }

  /**
   * Adjusts the pagination data to return extra items in both "edges" of the current page:
   * - If it is the first page (offset 0), then return offset: 0, limit: limit + 1.
   * - If it is not the first page, then return offset: offset - 1, limit: limit + 2.
   * @param paginationData pagination data to adjust.
   * @returns pagination data adjusted.
   */
  private getAdjustedPaginationForQueue(
    paginationData: PaginationData,
  ): PaginationData {
    if (paginationData.offset === 0) {
      return new PaginationData(
        paginationData.limit + 1,
        paginationData.offset,
      );
    } else {
      return new PaginationData(
        paginationData.limit + 2,
        paginationData.offset - 1,
      );
    }
  }

  private async parseTokenValue(args: {
    chainId: string;
    value: string;
    tokenAddress?: Address;
  }): Promise<string> {
    if (!args.tokenAddress) {
      return parseEther(args.value).toString();
    }
    const token = await this.tokenRepository.getToken({
      chainId: args.chainId,
      address: args.tokenAddress,
    });
    return parseUnits(args.value, token.decimals).toString();
  }

  private getNextPageFirstNonce(
    page: Page<DomainMultisigTransaction>,
  ): number | null {
    return this.hasNextPage(page) ? this.getLastTransactionNonce(page) : null;
  }

  private getPreviousPageLastNonce(
    page: Page<DomainMultisigTransaction>,
    paginationData?: PaginationData,
  ): number | null {
    return paginationData && paginationData.offset
      ? this.getFirstTransactionNonce(page)
      : null;
  }

  /**
   * If the page has next page, returns a copy of the original transactions page without its last element.
   * Otherwise the original page of transactions is returned.
   *
   * @param page page of Transactions.
   * @returns transactions array without its first element if there is next page.
   */
  private adjustTransactionsPage(
    page: Page<DomainMultisigTransaction>,
  ): Page<DomainMultisigTransaction> {
    return this.hasNextPage(page)
      ? { ...page, results: page.results.slice(0, -1) }
      : page;
  }

  /**
   * Checks the if page contains a next cursor.
   */
  private hasNextPage(page: Page<DomainMultisigTransaction>): boolean {
    return page.next !== null;
  }

  private getFirstTransactionNonce(
    page: Page<DomainMultisigTransaction>,
  ): number | null {
    return page.results[0]?.nonce ?? null;
  }

  private getLastTransactionNonce(
    page: Page<DomainMultisigTransaction>,
  ): number | null {
    return page.results.at(-1)?.nonce ?? null;
  }

  private verifyOrigin(transaction: ProposeTransactionDto): string | null {
    if (transaction.origin) {
      try {
        const note = this.multisigTransactionNoteMapper.mapTxNote(transaction);

        const origin = JSON.parse(transaction.origin);
        origin.note = note;

        return JSON.stringify(origin);
      } catch {
        // If the origin is not a valid JSON, we return null
      }
    }

    return null;
  }

  private logProposeTx(args: {
    chainId: string;
    safeAddress: Address;
    proposeTransactionDto: ProposeTransactionDto;
    access: PendingAccess;
  }): void {
    this.loggingService.info({
      // Logs about a private Safe do not identify its transactions
      ...(args.access === 'public' && {
        safeTxHash: args.proposeTransactionDto.safeTxHash,
      }),
      safeAddress: args.safeAddress,
      chainId: args.chainId,
      type: LogType.TransactionPropose,
    });
  }

  private async getPendingAccess(args: {
    caller: PrivateQueueCaller;
    chainId: string;
    safeAddress: Address;
  }): Promise<PendingAccess> {
    return this.privateQueueAccessService.getCallerAccess(args);
  }

  /**
   * Gets the (cached) transaction and the caller's access to the queue of its
   * Safe. A pending transaction hidden from the caller is not found.
   */
  private async getMultisigTransactionAccess(args: {
    chainId: string;
    safeTxHash: string;
    caller: PrivateQueueCaller;
    route: string;
  }): Promise<{
    transaction: DomainMultisigTransaction;
    access: PendingAccess;
  }> {
    const transaction = await this.safeRepository
      .getMultiSigTransaction({
        chainId: args.chainId,
        safeTransactionHash: args.safeTxHash,
      })
      .catch((error: unknown) => {
        throw this.withHiddenNotFoundHeaders(error, args.caller);
      });
    const access = await this.getTransactionAccess({ ...args, transaction });
    return { transaction, access };
  }

  /**
   * The caller's access to the queue of the Safe of the transaction. A
   * pending transaction hidden from the caller is not found.
   */
  private async getTransactionAccess(args: {
    chainId: string;
    transaction: DomainMultisigTransaction;
    caller: PrivateQueueCaller;
    route: string;
  }): Promise<PendingAccess> {
    const { transaction } = args;
    const access = await this.getPendingAccess({
      caller: args.caller,
      chainId: args.chainId,
      safeAddress: transaction.safe,
    });
    if (access === 'hidden' && !transaction.isExecuted) {
      throw hiddenNotFoundError();
    }
    this.logWouldHide({
      access,
      chainId: args.chainId,
      safeAddress: transaction.safe,
      route: args.route,
      transactions: [transaction],
    });
    return access;
  }

  /**
   * An unknown transaction carries the headers of a hidden one, so that the
   * two 404 responses are indistinguishable.
   */
  private withHiddenNotFoundHeaders(
    error: unknown,
    caller: PrivateQueueCaller,
  ): unknown {
    if (this.isNotFound(error)) {
      caller.setPrivateCacheHeaders();
    }
    return error;
  }

  private isNotFound(error: unknown): boolean {
    return (
      error instanceof DataSourceError && error.code === HttpStatus.NOT_FOUND
    );
  }

  private async getMultisigTransactionForCaller(args: {
    chainId: string;
    safeTxHash: string;
    caller: PrivateQueueCaller;
    route: string;
  }): Promise<{
    transaction: DomainMultisigTransaction;
    access: PendingAccess;
  }> {
    const { transaction, access } =
      await this.getMultisigTransactionAccess(args);
    if (!(await this.bypassesCache({ ...args, access, transaction }))) {
      return { transaction, access };
    }
    return {
      transaction: await this.safeRepository
        .getMultiSigTransactionWithNoCache({
          chainId: args.chainId,
          safeTransactionHash: args.safeTxHash,
        })
        .catch((error: unknown) => {
          throw this.withHiddenNotFoundHeaders(error, args.caller);
        }),
      access,
    };
  }

  /**
   * A transaction just proposed or confirmed, read past the cache when
   * {@link bypassesCache}.
   */
  private async readMultisigTransaction(args: {
    chainId: string;
    safeTxHash: string;
    access: PendingAccess;
  }): Promise<DomainMultisigTransaction> {
    const read = {
      chainId: args.chainId,
      safeTransactionHash: args.safeTxHash,
    };
    return (await this.bypassesCache(args))
      ? this.safeRepository.getMultiSigTransactionWithNoCache(read)
      : this.safeRepository.getMultiSigTransaction(read);
  }

  /**
   * Transactions of a private Safe, and pending ones on a private queue
   * chain, are not read from the cache: the event that replaces their events
   * carries no safeTxHash, and a switch of the Safe deletes them without
   * events. The chain, not the caller's access, decides: an owner gets
   * `public` access in `log` mode, every caller with enforcement `off`, and
   * the Transaction Service may enforce while the gateway does not.
   */
  private async bypassesCache(args: {
    chainId: string;
    access: PendingAccess;
    transaction?: DomainMultisigTransaction;
  }): Promise<boolean> {
    if (args.access !== 'public') {
      return true;
    }
    if (args.transaction?.isExecuted) {
      return false;
    }
    return this.privateQueueAccessService.isPrivateQueueChain(args.chainId);
  }

  private logWouldHide(args: {
    access: PendingAccess;
    chainId: string;
    safeAddress: Address;
    route: string;
    transactions: Array<DomainMultisigTransaction>;
  }): void {
    if (args.access !== 'would_hide') {
      return;
    }
    const count = args.transactions.filter((tx) => !tx.isExecuted).length;
    if (count > 0) {
      this.privateQueueAccessService.logWouldHide({
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        route: args.route,
        count,
      });
    }
  }
}
