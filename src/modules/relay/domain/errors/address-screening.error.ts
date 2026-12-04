import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';

// No address in the body: the SANCTIONS_SCREENING audit event names the match
export class AddressSanctionedError extends ForbiddenException {
  constructor() {
    super({
      code: 'SANCTIONED',
      message: 'One or more addresses cannot be accepted.',
    });
  }
}

export class AddressScreeningUnavailableError extends ServiceUnavailableException {
  constructor() {
    super({
      code: 'SCREENING_UNAVAILABLE',
      message: 'Sanctions screening is temporarily unavailable.',
    });
  }
}
