import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ValidationPipe } from '@/validation/pipes/validation.pipe';
import { PasskeysService } from '@/modules/passkeys/routes/passkeys.service';
import {
  CreatePasskeyBody,
  CreatePasskeySchema,
  GetPasskeyParamsSchema,
  GetRawIdsBySignerParamsSchema,
  PasskeyRawIdsResponse,
  PasskeyResponse,
  type CreatePasskeyDto,
  type GetPasskeyParams,
  type GetRawIdsBySignerParams,
} from '@/modules/passkeys/routes/entities/passkey.dto.entity';
import { PasskeysCreationRateLimitGuard } from '@/modules/passkeys/routes/guards/passkeys-creation-rate-limit.guard';
import { PasskeysReadRateLimitGuard } from '@/modules/passkeys/routes/guards/passkeys-read-rate-limit.guard';

@ApiTags('passkeys')
@Controller({ path: 'passkeys', version: '1' })
export class PasskeysController {
  public constructor(private readonly passkeysService: PasskeysService) {}

  @ApiOperation({
    summary: 'Register passkey',
    description:
      'Stores an immutable passkey record. Repeating the same registration returns 200; a different record for the same (rpId, rawId) returns 409.',
  })
  @ApiBody({ type: CreatePasskeyBody })
  @ApiCreatedResponse({ type: PasskeyResponse })
  @ApiOkResponse({ type: PasskeyResponse })
  @ApiBadRequestResponse()
  @ApiConflictResponse()
  @Post()
  @UseGuards(PasskeysCreationRateLimitGuard)
  public async create(
    @Body(new ValidationPipe(CreatePasskeySchema, HttpStatus.BAD_REQUEST))
    body: CreatePasskeyDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PasskeyResponse> {
    const { created, passkey } = await this.passkeysService.create(body);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return passkey;
  }

  @ApiOperation({ summary: 'Get passkey' })
  @ApiOkResponse({ type: PasskeyResponse })
  @ApiBadRequestResponse()
  @ApiNotFoundResponse()
  @Get(':rpId/:rawId')
  @UseGuards(PasskeysReadRateLimitGuard)
  public async get(
    @Param(new ValidationPipe(GetPasskeyParamsSchema, HttpStatus.BAD_REQUEST))
    params: GetPasskeyParams,
  ): Promise<PasskeyResponse> {
    return this.passkeysService.get(params);
  }

  @ApiOperation({
    summary: 'Get rawIds by passkey signer',
    description:
      'Returns every rawId stored for the passkey signer under the rpId. The list is empty when nothing is stored.',
  })
  @ApiOkResponse({ type: PasskeyRawIdsResponse })
  @ApiBadRequestResponse()
  @Get(':rpId/by-signer/:signerAddress')
  @UseGuards(PasskeysReadRateLimitGuard)
  public async getRawIdsBySigner(
    @Param(
      new ValidationPipe(GetRawIdsBySignerParamsSchema, HttpStatus.BAD_REQUEST),
    )
    params: GetRawIdsBySignerParams,
  ): Promise<PasskeyRawIdsResponse> {
    return this.passkeysService.getRawIdsBySigner(params);
  }
}
