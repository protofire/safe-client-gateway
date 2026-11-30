import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import type { Address, Hex } from 'viem';
import { AddressSchema } from '@/validation/entities/schemas/address.schema';
import {
  PASSKEY_VERIFIERS,
  RP_ID_MAX_LENGTH,
} from '@/modules/passkeys/domain/passkeys.constants';
import {
  getSigner,
  isCanonicalRawId,
  isOnP256Curve,
} from '@/modules/passkeys/domain/passkey-signer';

const CoordinateSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, { error: 'Invalid coordinate' })
  .transform((value) => value.toLowerCase() as Hex);

export const RpIdSchema = z
  .string()
  .min(1)
  .max(RP_ID_MAX_LENGTH)
  .transform((value) => value.toLowerCase());

export const RawIdSchema = z
  .string()
  .refine(isCanonicalRawId, { error: 'Invalid rawId' });

const VerifiersSchema = z
  .string()
  .transform((value) => value.toLowerCase())
  .refine((value) => value === PASSKEY_VERIFIERS, {
    error: 'Unsupported verifiers',
  });

// The trailing transform is a pipe, so it only runs once every field above is valid.
export const CreatePasskeySchema = z
  .strictObject({
    rpId: RpIdSchema,
    rawId: RawIdSchema,
    x: CoordinateSchema,
    y: CoordinateSchema,
    verifiers: VerifiersSchema,
    signerAddress: AddressSchema,
  })
  .transform((value, ctx) => {
    if (!isOnP256Curve(BigInt(value.x), BigInt(value.y))) {
      ctx.addIssue({
        code: 'custom',
        path: ['x'],
        message: 'Invalid P-256 public key',
      });
      return z.NEVER;
    }
    if (getSigner(value) !== value.signerAddress) {
      ctx.addIssue({
        code: 'custom',
        path: ['signerAddress'],
        message: 'signerAddress does not match the passkey signer',
      });
      return z.NEVER;
    }
    return value;
  });

export const GetPasskeyParamsSchema = z.object({
  rpId: RpIdSchema,
  rawId: RawIdSchema,
});

export const GetRawIdsBySignerParamsSchema = z.object({
  rpId: RpIdSchema,
  signerAddress: AddressSchema,
});

export type CreatePasskeyDto = z.infer<typeof CreatePasskeySchema>;
export type GetPasskeyParams = z.infer<typeof GetPasskeyParamsSchema>;
export type GetRawIdsBySignerParams = z.infer<
  typeof GetRawIdsBySignerParamsSchema
>;

export class CreatePasskeyBody {
  @ApiProperty({ type: String })
  public readonly rpId!: string;
  @ApiProperty({ type: String, description: 'Unpadded base64url' })
  public readonly rawId!: string;
  @ApiProperty({ type: String })
  public readonly x!: Hex;
  @ApiProperty({ type: String })
  public readonly y!: Hex;
  @ApiProperty({ type: String })
  public readonly verifiers!: string;
  @ApiProperty({ type: String })
  public readonly signerAddress!: Address;
}

export class PasskeyResponse extends CreatePasskeyBody {
  @ApiProperty({ type: Date })
  public readonly createdAt!: Date;
}

export class PasskeyRawIdsResponse {
  @ApiProperty({ type: String, isArray: true })
  public readonly rawIds!: Array<string>;
}
