import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { DataSourceError } from '@/domain/errors/data-source.error';
import { ITransactionApiManager } from '@/domain/interfaces/transaction-api.manager.interface';
import { ILoggingService, LoggingService } from '@/logging/logging.interface';
import { asError } from '@/logging/utils';
import { IChainsRepository } from '@/modules/chains/domain/chains.repository.interface';
import {
  type PrivateQueueMode,
  type PrivateQueueModeRecord,
  PrivateQueueModeRecordSchema,
} from '@/modules/private-queue/domain/entities/private-queue-mode.entity';
import type { IPrivateQueueRepository } from '@/modules/private-queue/domain/private-queue.repository.interface';

@Injectable()
export class PrivateQueueRepository implements IPrivateQueueRepository {
  static readonly FEATURE = 'PRIVATE_QUEUE';

  constructor(
    @Inject(ITransactionApiManager)
    private readonly transactionApiManager: ITransactionApiManager,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {}

  async isAvailable(chainId: string): Promise<boolean> {
    const chain = await this.chainsRepository.getChain(chainId);
    return chain.features.includes(PrivateQueueRepository.FEATURE);
  }

  async getMode(
    chainId: string,
    safeAddress: Address,
  ): Promise<PrivateQueueModeRecord> {
    // A chain config read error goes to the registry (fail-closed)
    const isAvailable = await this.isAvailable(chainId).catch(() => true);
    if (!isAvailable) {
      return this.defaultRecord(safeAddress, 'off');
    }
    try {
      const api = await this.transactionApiManager.getApi(chainId);
      const record = await api.getPrivateQueueMode(safeAddress);
      return PrivateQueueModeRecordSchema.parse(record);
    } catch (error) {
      const log = {
        chainId,
        safe: safeAddress,
        error: asError(error).message,
      };
      if (this.isRefused(error)) {
        // Every Safe of the chain looks shared with an empty queue until fixed
        this.loggingService.error({
          type: 'private_queue_mode_refused',
          ...log,
          hint: 'Check TX_SERVICE_API_KEY is in TX_SERVICE_READ_SERVICE_KEYS of the Transaction Service and that it has the private queue endpoint',
        });
      } else {
        this.loggingService.warn({
          type: 'private_queue_mode_unavailable',
          ...log,
        });
      }
      return this.defaultRecord(safeAddress, 'shared');
    }
  }

  /**
   * The Transaction Service answers 404 without a valid service key, and
   * when its private queue endpoint is not deployed.
   */
  private isRefused(error: unknown): boolean {
    return (
      error instanceof DataSourceError &&
      [
        HttpStatus.UNAUTHORIZED,
        HttpStatus.FORBIDDEN,
        HttpStatus.NOT_FOUND,
      ].includes(error.code ?? 0)
    );
  }

  async setMode(args: {
    chainId: string;
    safeAddress: Address;
    mode: PrivateQueueMode;
    updatedBy: Address;
    timestamp: number;
    signature: Hex;
  }): Promise<PrivateQueueModeRecord> {
    const api = await this.transactionApiManager.getApi(args.chainId);
    try {
      const record = await api.putPrivateQueueMode(args.safeAddress, {
        mode: args.mode,
        updatedBy: args.updatedBy,
        timestamp: args.timestamp,
        signature: args.signature,
      });
      return PrivateQueueModeRecordSchema.parse(record);
    } finally {
      await api.clearPrivateQueueMode(args.safeAddress);
    }
  }

  async clearMode(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<void> {
    const api = await this.transactionApiManager.getApi(args.chainId);
    await api.clearPrivateQueueMode(args.safeAddress);
  }

  private defaultRecord(
    safeAddress: Address,
    mode: PrivateQueueMode,
  ): PrivateQueueModeRecord {
    return {
      address: safeAddress,
      mode,
      enabledAt: null,
      updatedBy: null,
      timestamp: 0,
      modified: null,
    };
  }
}
