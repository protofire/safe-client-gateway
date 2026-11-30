import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import type { Hex } from 'viem';
import {
  PrivateQueueModeSchema,
  type PrivateQueueMode,
} from '@/modules/private-queue/domain/entities/private-queue-mode.entity';
import { SignatureSchema } from '@/validation/entities/schemas/signature.schema';

export const SetPrivateQueueModeDtoSchema = z.object({
  mode: PrivateQueueModeSchema,
  timestamp: z.number().int().nonnegative(),
  signature: SignatureSchema,
});

export class SetPrivateQueueModeDto implements z.infer<
  typeof SetPrivateQueueModeDtoSchema
> {
  @ApiProperty({ enum: PrivateQueueModeSchema.options })
  mode!: PrivateQueueMode;

  @ApiProperty({ description: 'Unix timestamp in seconds' })
  timestamp!: number;

  @ApiProperty({
    description:
      'EIP-712 signature of PrivateQueueMode(address safe,string mode,uint256 timestamp) by a current owner',
  })
  signature!: Hex;
}
