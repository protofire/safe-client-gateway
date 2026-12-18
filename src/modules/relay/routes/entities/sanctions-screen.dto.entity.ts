import { ApiProperty } from '@nestjs/swagger';
import type { z } from 'zod';
import type { Address } from 'viem';
import type { SanctionsScreenDtoSchema } from '@/modules/relay/routes/entities/schemas/sanctions-screen.dto.schema';

export class SanctionsScreenDto implements z.infer<
  typeof SanctionsScreenDtoSchema
> {
  @ApiProperty({ type: String, isArray: true, minItems: 1, maxItems: 20 })
  addresses!: Array<Address>;

  @ApiProperty({ example: 'safenet-check' })
  source!: string;
}
