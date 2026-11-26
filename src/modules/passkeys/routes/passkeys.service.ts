import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { IConfigurationService } from '@/config/configuration.service.interface';
import { IPasskeysRepository } from '@/modules/passkeys/domain/passkeys.repository.interface';
import type { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';
import type {
  CreatePasskeyDto,
  GetPasskeyParams,
  GetRawIdsBySignerParams,
} from '@/modules/passkeys/routes/entities/passkey.dto.entity';

@Injectable()
export class PasskeysService {
  private readonly allowedRpIds: Array<string>;

  public constructor(
    @Inject(IPasskeysRepository)
    private readonly passkeysRepository: IPasskeysRepository,
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
  ) {
    this.allowedRpIds = configurationService.getOrThrow<Array<string>>(
      'passkeys.allowedRpIds',
    );
  }

  public async create(
    dto: CreatePasskeyDto,
  ): Promise<{ created: boolean; passkey: Passkey }> {
    this.assertAllowedRpId(dto.rpId);

    const { created, passkey } = await this.passkeysRepository.insertOrGet({
      rpId: dto.rpId,
      rawId: dto.rawId,
      signerAddress: dto.signerAddress,
      x: dto.x,
      y: dto.y,
      verifiers: dto.verifiers,
    });
    if (
      !created &&
      (passkey.signerAddress !== dto.signerAddress ||
        passkey.x !== dto.x ||
        passkey.y !== dto.y ||
        passkey.verifiers !== dto.verifiers)
    ) {
      throw new ConflictException('Passkey already registered');
    }
    return { created, passkey };
  }

  public async get(args: GetPasskeyParams): Promise<Passkey> {
    this.assertAllowedRpId(args.rpId);
    const passkey = await this.passkeysRepository.findOne(args);
    if (!passkey) {
      throw new NotFoundException('Passkey not found');
    }
    return passkey;
  }

  public async getRawIdsBySigner(
    args: GetRawIdsBySignerParams,
  ): Promise<{ rawIds: Array<string> }> {
    this.assertAllowedRpId(args.rpId);
    const rawIds = await this.passkeysRepository.findRawIdsBySigner(args);
    return { rawIds };
  }

  private assertAllowedRpId(rpId: string): void {
    if (!this.allowedRpIds.includes(rpId)) {
      throw new BadRequestException('Unsupported rpId');
    }
  }
}
