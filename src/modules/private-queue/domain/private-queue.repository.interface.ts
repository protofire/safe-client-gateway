import { Module } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { TransactionApiManagerModule } from '@/domain/interfaces/transaction-api.manager.interface';
import { ChainsModule } from '@/modules/chains/chains.module';
import { PrivateQueueRepository } from '@/modules/private-queue/domain/private-queue.repository';
import type {
  PrivateQueueMode,
  PrivateQueueModeRecord,
} from '@/modules/private-queue/domain/entities/private-queue-mode.entity';

export const IPrivateQueueRepository = Symbol('IPrivateQueueRepository');

export interface IPrivateQueueRepository {
  /**
   * Whether the private queue is available on the chain (`PRIVATE_QUEUE`
   * chain feature). Throws if the chain config cannot be read.
   */
  isAvailable(chainId: string): Promise<boolean>;

  /**
   * Mode of the Safe: `off` without the chain feature (no registry call),
   * `shared` if the registry cannot be read (fail-closed).
   */
  getMode(
    chainId: string,
    safeAddress: Address,
  ): Promise<PrivateQueueModeRecord>;

  setMode(args: {
    chainId: string;
    safeAddress: Address;
    mode: PrivateQueueMode;
    updatedBy: Address;
    timestamp: number;
    signature: Hex;
  }): Promise<PrivateQueueModeRecord>;

  clearMode(args: { chainId: string; safeAddress: Address }): Promise<void>;
}

@Module({
  imports: [ChainsModule, TransactionApiManagerModule],
  providers: [
    { provide: IPrivateQueueRepository, useClass: PrivateQueueRepository },
  ],
  exports: [IPrivateQueueRepository],
})
export class PrivateQueueRepositoryModule {}
