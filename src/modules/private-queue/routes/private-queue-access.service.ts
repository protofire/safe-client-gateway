import {
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Address, isAddressEqual } from 'viem';
import { IConfigurationService } from '@/config/configuration.service.interface';
import { DataSourceError } from '@/domain/errors/data-source.error';
import { ILoggingService, LoggingService } from '@/logging/logging.interface';
import { AuthPayload } from '@/modules/auth/domain/entities/auth-payload.entity';
import type {
  PrivateQueueEnforcement,
  PrivateQueueMode,
} from '@/modules/private-queue/domain/entities/private-queue-mode.entity';
import { IPrivateQueueRepository } from '@/modules/private-queue/domain/private-queue.repository.interface';
import { verifyPrivateQueueModeSignature } from '@/modules/private-queue/domain/private-queue-signature.helper';
import type { PrivateQueueCaller } from '@/modules/private-queue/routes/entities/private-queue-caller.entity';
import type { PrivateQueueStatus } from '@/modules/private-queue/routes/entities/private-queue-status.entity';
import type { SetPrivateQueueModeDto } from '@/modules/private-queue/routes/entities/set-private-queue-mode.dto.entity';
import { ISafeRepository } from '@/modules/safe/domain/safe.repository.interface';
import type { MultisigTransaction } from '@/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '@/modules/safe/domain/entities/safe.entity';

/**
 * How the pending transactions of a Safe are served to a caller:
 * - `public`: as usual (no private queue, enforcement off, or `log` mode for
 *   a caller who can read);
 * - `owner`: private Safe, the caller can read: as usual, not shared-cached;
 * - `hidden`: private Safe, the caller cannot read: pending rows are hidden;
 * - `would_hide`: as `hidden`, but in `log` mode: served as usual, logged.
 */
export type PendingAccess = 'public' | 'owner' | 'hidden' | 'would_hide';

/**
 * The error for an entity hidden from the caller: the one of the Transaction
 * Service for an unknown entity, so that it looks like a non-existent one.
 */
export function hiddenNotFoundError(): DataSourceError {
  return new DataSourceError('An error occurred', HttpStatus.NOT_FOUND);
}

@Injectable()
export class PrivateQueueAccessService {
  private static readonly MAX_TIMESTAMP_DRIFT_SECONDS = 600;
  private static readonly HIDDEN_MODES: Array<PrivateQueueMode> = [
    'links',
    'shared',
  ];
  private static readonly REFUSALS: Record<
    Exclude<PrivateQueueMode, 'off'>,
    string
  > = {
    links: 'Public proposals are disabled for this Safe',
    shared: 'Sign in as an owner of this Safe',
  };

  private readonly enforcement: PrivateQueueEnforcement;

  constructor(
    @Inject(IPrivateQueueRepository)
    private readonly privateQueueRepository: IPrivateQueueRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {
    this.enforcement = configurationService.getOrThrow<PrivateQueueEnforcement>(
      'privateQueue.enforcement',
    );
  }

  /**
   * Whether the pending transactions of the Safe are hidden from callers
   * without {@link canRead}. In `log` mode nothing is hidden, but what would
   * be is logged.
   */
  async isHidden(
    chainId: string,
    safeAddress: Address,
    logContext?: { route: string; count?: number },
  ): Promise<boolean> {
    if (this.enforcement === 'off') {
      return false;
    }
    const { mode } = await this.privateQueueRepository.getMode(
      chainId,
      safeAddress,
    );
    if (!PrivateQueueAccessService.HIDDEN_MODES.includes(mode)) {
      return false;
    }
    if (this.enforcement === 'enforce') {
      return true;
    }
    this.logWouldHide({
      chainId,
      safeAddress,
      route: logContext?.route,
      count: logContext?.count,
    });
    return false;
  }

  async getPendingAccess(args: {
    authPayload: AuthPayload;
    chainId: string;
    safeAddress: Address;
  }): Promise<PendingAccess> {
    if (this.enforcement === 'off') {
      return 'public';
    }
    const { mode } = await this.privateQueueRepository.getMode(
      args.chainId,
      args.safeAddress,
    );
    if (!PrivateQueueAccessService.HIDDEN_MODES.includes(mode)) {
      return 'public';
    }
    const canRead = await this.canRead(args);
    return this.toPendingAccess(canRead);
  }

  /**
   * {@link getPendingAccess} for the caller of a route. Keeps the response
   * out of shared caches when it depends on the caller's session.
   */
  async getCallerAccess(args: {
    caller: PrivateQueueCaller;
    chainId: string;
    safeAddress: Address;
  }): Promise<PendingAccess> {
    const access = await this.getPendingAccess({
      authPayload: args.caller.authPayload,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    this.setCacheHeaders(args.caller, access);
    return access;
  }

  /**
   * {@link assertCanWrite} for the caller of a route.
   */
  async assertCallerCanWrite(args: {
    caller: PrivateQueueCaller;
    chainId: string;
    safeAddress: Address;
    route: string;
  }): Promise<PendingAccess> {
    const access = await this.assertCanWrite({
      authPayload: args.caller.authPayload,
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      route: args.route,
    });
    this.setCacheHeaders(args.caller, access);
    return access;
  }

  /**
   * The nonces of the Safe. A caller who cannot read its queue is
   * recommended the Safe nonce, as if the queue was empty.
   */
  async getNonces(args: {
    caller: PrivateQueueCaller;
    chainId: string;
    safeAddress: Address;
    route: string;
  }): Promise<{ currentNonce: number; recommendedNonce: number }> {
    const access = await this.getCallerAccess(args);
    if (access === 'hidden') {
      const safe = await this.safeRepository.getSafe({
        chainId: args.chainId,
        address: args.safeAddress,
      });
      return { currentNonce: safe.nonce, recommendedNonce: safe.nonce };
    }
    const nonces = await this.safeRepository.getNonces({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    const queuedNonces = nonces.recommendedNonce - nonces.currentNonce;
    if (access === 'would_hide' && queuedNonces > 0) {
      this.logWouldHide({ ...args, count: queuedNonces });
    }
    return nonces;
  }

  /**
   * The number of queued transactions of the Safe and the transactions
   * themselves, `null` when the queue is hidden from the caller.
   */
  async getQueueSummary(args: {
    chainId: string;
    safe: Safe;
    access: PendingAccess;
    route: string;
  }): Promise<{
    count: number;
    results: Array<MultisigTransaction> | null;
  }> {
    if (args.access === 'hidden') {
      return { count: 0, results: null };
    }
    const queue = await this.safeRepository.getTransactionQueue({
      chainId: args.chainId,
      safe: args.safe,
    });
    const count = queue.count ?? 0;
    if (args.access === 'would_hide' && count > 0) {
      this.logWouldHide({
        chainId: args.chainId,
        safeAddress: args.safe.address,
        route: args.route,
        count,
      });
    }
    return { count, results: queue.results };
  }

  /**
   * Refuses a public write (proposal, confirmation) to a private Safe:
   * always in `links`, without {@link canRead} in `shared`. In `log` mode the
   * refusal is only logged.
   */
  async assertCanWrite(args: {
    authPayload: AuthPayload;
    chainId: string;
    safeAddress: Address;
    route: string;
  }): Promise<PendingAccess> {
    if (this.enforcement === 'off') {
      return 'public';
    }
    const { mode } = await this.privateQueueRepository.getMode(
      args.chainId,
      args.safeAddress,
    );
    if (mode === 'off') {
      return 'public';
    }
    const canRead = await this.canRead(args);
    if (mode === 'shared' && canRead) {
      return this.toPendingAccess(canRead);
    }
    if (this.enforcement === 'enforce') {
      throw new ForbiddenException({
        message: PrivateQueueAccessService.REFUSALS[mode],
      });
    }
    this.loggingService.info({
      type: 'private_queue_would_refuse',
      chainId: args.chainId,
      safe: args.safeAddress,
      route: args.route,
      count: 1,
    });
    return this.toPendingAccess(canRead);
  }

  /**
   * Refuses a message write (creation, signature) to a private Safe from a
   * caller without {@link canRead}, in `links` as in `shared`. Owners can
   * write in both modes. In `log` mode the refusal is only logged.
   */
  async assertCallerCanWriteMessages(args: {
    caller: PrivateQueueCaller;
    chainId: string;
    safeAddress: Address;
    route: string;
  }): Promise<PendingAccess> {
    const access = await this.getCallerAccess(args);
    if (access === 'hidden') {
      throw new ForbiddenException({
        message: PrivateQueueAccessService.REFUSALS.shared,
      });
    }
    if (access === 'would_hide') {
      this.loggingService.info({
        type: 'private_queue_would_refuse',
        chainId: args.chainId,
        safe: args.safeAddress,
        route: args.route,
        count: 1,
      });
    }
    return access;
  }

  logWouldHide(args: {
    chainId: string;
    safeAddress: Address;
    route?: string;
    count?: number;
  }): void {
    this.loggingService.info({
      type: 'private_queue_would_hide',
      chainId: args.chainId,
      safe: args.safeAddress,
      route: args.route,
      count: args.count,
    });
  }

  /**
   * Whether the session signer is a current owner of the Safe. The chain the
   * session was issued for does not matter.
   */
  async canRead(args: {
    authPayload: AuthPayload;
    chainId: string;
    safeAddress: Address;
  }): Promise<boolean> {
    const signer = args.authPayload.signer_address;
    if (!signer) {
      return false;
    }
    return this.isOwner({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      address: signer,
    });
  }

  async getStatus(args: {
    authPayload: AuthPayload;
    chainId: string;
    safeAddress: Address;
  }): Promise<PrivateQueueStatus> {
    // null: the chain config could not be read, the mode is still looked up (fail-closed)
    const available = await this.privateQueueRepository
      .isAvailable(args.chainId)
      .catch(() => null);
    if (available === false) {
      return { mode: 'off', available: false, canRead: false };
    }
    const [{ mode }, canRead] = await Promise.all([
      this.privateQueueRepository.getMode(args.chainId, args.safeAddress),
      this.canRead(args),
    ]);
    return { mode, available: available === true, canRead };
  }

  async setMode(args: {
    authPayload: AuthPayload;
    chainId: string;
    safeAddress: Address;
    setPrivateQueueModeDto: SetPrivateQueueModeDto;
  }): Promise<PrivateQueueStatus> {
    const { mode, timestamp, signature } = args.setPrivateQueueModeDto;
    if (!(await this.privateQueueRepository.isAvailable(args.chainId))) {
      throw new NotFoundException();
    }
    const nowSeconds = Math.floor(Date.now() / 1_000);
    if (
      Math.abs(nowSeconds - timestamp) >
      PrivateQueueAccessService.MAX_TIMESTAMP_DRIFT_SECONDS
    ) {
      throw new UnauthorizedException();
    }
    const signer = await verifyPrivateQueueModeSignature({
      chainId: args.chainId,
      safe: args.safeAddress,
      mode,
      timestamp,
      signature,
    }).catch(() => null);
    if (
      !signer ||
      !(await this.isOwner({
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        address: signer,
      }))
    ) {
      throw new UnauthorizedException();
    }
    const current = await this.privateQueueRepository.getMode(
      args.chainId,
      args.safeAddress,
    );
    if (timestamp <= current.timestamp) {
      throw new ConflictException();
    }
    const record = await this.privateQueueRepository.setMode({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      mode,
      updatedBy: signer,
      timestamp,
      signature,
    });
    return {
      mode: record.mode,
      available: true,
      canRead: await this.canRead(args),
    };
  }

  private setCacheHeaders(
    caller: PrivateQueueCaller,
    access: PendingAccess,
  ): void {
    if (access === 'owner' || access === 'hidden') {
      caller.setPrivateCacheHeaders();
    }
  }

  private toPendingAccess(canRead: boolean): PendingAccess {
    if (this.enforcement === 'enforce') {
      return canRead ? 'owner' : 'hidden';
    }
    return canRead ? 'public' : 'would_hide';
  }

  private async isOwner(args: {
    chainId: string;
    safeAddress: Address;
    address: Address;
  }): Promise<boolean> {
    return this.safeRepository
      .getSafe({ chainId: args.chainId, address: args.safeAddress })
      .then((safe) => {
        return safe.owners.some((owner) => isAddressEqual(owner, args.address));
      })
      .catch(() => false);
  }
}
