import { Inject, Injectable } from '@nestjs/common';
import { GetEstimationDto } from '@/modules/estimations/domain/entities/get-estimation.dto.entity';
import { EstimationsRepository } from '@/modules/estimations/domain/estimations.repository';
import { IEstimationsRepository } from '@/modules/estimations/domain/estimations.repository.interface';
import { EstimationResponse } from '@/modules/estimations/routes/entities/estimation-response.entity';
import type { Address } from 'viem';
import type { PrivateQueueCaller } from '@/modules/private-queue/routes/entities/private-queue-caller.entity';
import { PrivateQueueAccessService } from '@/modules/private-queue/routes/private-queue-access.service';

@Injectable()
export class EstimationsService {
  constructor(
    @Inject(IEstimationsRepository)
    private readonly estimationsRepository: EstimationsRepository,
    private readonly privateQueueAccessService: PrivateQueueAccessService,
  ) {}

  /**
   * Returns an {@link Estimation}, and also the current and recommended next nonce to use.
   * The current nonce is the Safe nonce.
   * The next recommended nonce is the maximum between the current Safe nonce and the Safe
   * last transaction nonce plus 1. If there is no last transaction, or the caller cannot read
   * the private queue of the Safe, the Safe nonce is returned.
   *
   * @returns {@link EstimationResponse} containing {@link Estimation}, and both
   * current and recommended next nonce values
   */
  async getEstimation(args: {
    chainId: string;
    address: Address;
    getEstimationDto: GetEstimationDto;
    caller: PrivateQueueCaller;
  }): Promise<EstimationResponse> {
    const { caller, ...estimationArgs } = args;
    const estimation =
      await this.estimationsRepository.getEstimation(estimationArgs);
    const nonceState = await this.privateQueueAccessService.getNonces({
      caller,
      chainId: args.chainId,
      safeAddress: args.address,
      route: 'multisig-transactions/estimations',
    });
    return new EstimationResponse(
      nonceState.currentNonce,
      nonceState.recommendedNonce,
      estimation.safeTxGas,
    );
  }
}
