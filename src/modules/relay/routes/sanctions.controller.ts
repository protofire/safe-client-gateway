import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { BasicAuthGuard } from '@/routes/common/auth/basic-auth.guard';
import { ValidationPipe } from '@/validation/pipes/validation.pipe';
import { NumericStringSchema } from '@/validation/entities/schemas/numeric-string.schema';
import { SanctionsScreenDtoSchema } from '@/modules/relay/routes/entities/schemas/sanctions-screen.dto.schema';
import { SanctionsScreenDto } from '@/modules/relay/routes/entities/sanctions-screen.dto.entity';
import { SanctionsService } from '@/modules/relay/routes/sanctions.service';
import type { AddressScreeningOutcome } from '@/modules/relay/domain/sanctions/address-screening.service';

/**
 * Internal only (service-to-service, AUTH_TOKEN like the config-service hooks):
 * lets e.g. safenet-proxy screen addresses with the relay's OFAC list.
 * 200 clear/disabled, 403 SANCTIONED, 503 SCREENING_UNAVAILABLE.
 */
@ApiExcludeController()
@Controller({
  version: '1',
  path: 'chains/:chainId/sanctions',
})
export class SanctionsController {
  constructor(private readonly sanctionsService: SanctionsService) {}

  @UseGuards(BasicAuthGuard)
  @Post('screen')
  @HttpCode(HttpStatus.OK)
  screen(
    @Param('chainId', new ValidationPipe(NumericStringSchema)) chainId: string,
    @Body(new ValidationPipe(SanctionsScreenDtoSchema))
    dto: SanctionsScreenDto,
  ): AddressScreeningOutcome {
    return this.sanctionsService.screen({ chainId, dto });
  }
}
