import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Put,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Address } from 'viem';
import { AuthPayload } from '@/modules/auth/domain/entities/auth-payload.entity';
import { Auth } from '@/modules/auth/routes/decorators/auth.decorator';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import { PrivateQueueStatus } from '@/modules/private-queue/routes/entities/private-queue-status.entity';
import {
  SetPrivateQueueModeDto,
  SetPrivateQueueModeDtoSchema,
} from '@/modules/private-queue/routes/entities/set-private-queue-mode.dto.entity';
import { PrivateQueueAccessService } from '@/modules/private-queue/routes/private-queue-access.service';
import { PrivateQueueCacheControlInterceptor } from '@/modules/private-queue/routes/private-queue-cache-control.interceptor';
import { AddressSchema } from '@/validation/entities/schemas/address.schema';
import { ValidationPipe } from '@/validation/pipes/validation.pipe';

@ApiTags('private-queue')
@Controller({
  version: '1',
  path: 'chains/:chainId/safes/:safeAddress/private-queue',
})
@UseInterceptors(PrivateQueueCacheControlInterceptor)
export class PrivateQueueController {
  constructor(
    private readonly privateQueueAccessService: PrivateQueueAccessService,
  ) {}

  @ApiOperation({
    summary: 'Get private queue status',
    description:
      'Returns the private queue mode of the Safe, whether the private queue is available on the chain and whether the session signer may read the queue.',
  })
  @ApiOkResponse({ type: PrivateQueueStatus })
  @Get()
  @UseGuards(AnonymousFallbackAuthGuard)
  async getStatus(
    @Param('chainId') chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Auth() authPayload: AuthPayload,
  ): Promise<PrivateQueueStatus> {
    return this.privateQueueAccessService.getStatus({
      authPayload,
      chainId,
      safeAddress,
    });
  }

  @ApiOperation({
    summary: 'Set private queue mode',
    description:
      'Sets the private queue mode of the Safe. Requires an EIP-712 signature by a current owner.',
  })
  @ApiOkResponse({ type: PrivateQueueStatus })
  @ApiNotFoundResponse({ description: 'Private queue not available on chain' })
  @ApiUnauthorizedResponse({
    description: 'Invalid signature, signer not an owner or expired timestamp',
  })
  @ApiConflictResponse({ description: 'Stale timestamp' })
  @ApiUnprocessableEntityResponse({ description: 'Invalid body' })
  @HttpCode(200)
  @Put()
  @UseGuards(AnonymousFallbackAuthGuard)
  async setMode(
    @Param('chainId') chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Body(new ValidationPipe(SetPrivateQueueModeDtoSchema))
    setPrivateQueueModeDto: SetPrivateQueueModeDto,
    @Auth() authPayload: AuthPayload,
  ): Promise<PrivateQueueStatus> {
    return this.privateQueueAccessService.setMode({
      authPayload,
      chainId,
      safeAddress,
      setPrivateQueueModeDto,
    });
  }
}
