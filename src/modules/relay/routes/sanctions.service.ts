import { Injectable } from '@nestjs/common';
import {
  AddressScreeningService,
  type AddressScreeningOutcome,
} from '@/modules/relay/domain/sanctions/address-screening.service';
import type { SanctionsScreenDto } from '@/modules/relay/routes/entities/sanctions-screen.dto.entity';

@Injectable()
export class SanctionsService {
  constructor(
    private readonly addressScreeningService: AddressScreeningService,
  ) {}

  screen(args: {
    chainId: string;
    dto: SanctionsScreenDto;
  }): AddressScreeningOutcome {
    return this.addressScreeningService.screen({
      chainId: args.chainId,
      addresses: args.dto.addresses,
      source: args.dto.source,
    });
  }
}
