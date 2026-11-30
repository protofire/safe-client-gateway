import { ApiProperty } from '@nestjs/swagger';
import {
  PrivateQueueModeSchema,
  type PrivateQueueMode,
} from '@/modules/private-queue/domain/entities/private-queue-mode.entity';

export class PrivateQueueStatus {
  @ApiProperty({ enum: PrivateQueueModeSchema.options })
  mode!: PrivateQueueMode;

  @ApiProperty({
    description: 'Whether the private queue is available on the chain',
  })
  available!: boolean;

  @ApiProperty({
    description:
      'Whether the session signer is a current owner of the Safe on this chain',
  })
  canRead!: boolean;
}
