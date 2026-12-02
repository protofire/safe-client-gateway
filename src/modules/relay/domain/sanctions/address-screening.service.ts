import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { LogType } from '@/domain/common/entities/log-type.entity';
import {
  LoggingService,
  type ILoggingService,
} from '@/logging/logging.interface';
import {
  SanctionsListService,
  type SanctionsListVersion,
} from '@/modules/relay/domain/sanctions/sanctions-list.service';
import {
  AddressSanctionedError,
  AddressScreeningUnavailableError,
} from '@/modules/relay/domain/errors/address-screening.error';

export type AddressScreeningOutcome =
  | { result: 'clear'; list: SanctionsListVersion | null }
  | { result: 'disabled' };

/** Screens plain addresses for internal callers (e.g. safenet-proxy); same list and audit event as /relay. */
@Injectable()
export class AddressScreeningService {
  constructor(
    private readonly sanctionsList: SanctionsListService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {}

  screen(args: {
    chainId: string;
    addresses: ReadonlyArray<Address>;
    source: string;
  }): AddressScreeningOutcome {
    if (!this.sanctionsList.isEnabled()) {
      return { result: 'disabled' };
    }
    const unique = [...new Set(args.addresses)];
    const check = this.sanctionsList.check(unique);
    // Audit record of every check (10-year sink routes on this type); no IPs by design
    const event = {
      type: LogType.SanctionsScreening,
      chainId: args.chainId,
      source: args.source,
      screened: unique.map((address) => ({ address, role: 'requested' })),
      result: check.result,
      matches: check.matches,
      list: check.list,
      at: new Date().toISOString(),
    };

    if (check.result === 'clear') {
      this.loggingService.info(event);
      return { result: 'clear', list: check.list };
    }
    this.loggingService.warn(event);
    throw check.result === 'hit'
      ? new AddressSanctionedError()
      : new AddressScreeningUnavailableError();
  }
}
