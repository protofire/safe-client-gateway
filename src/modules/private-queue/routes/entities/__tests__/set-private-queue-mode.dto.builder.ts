import { faker } from '@faker-js/faker';
import type { Hex } from 'viem';
import { Builder, type IBuilder } from '@/__tests__/builder';
import type { SetPrivateQueueModeDto } from '@/modules/private-queue/routes/entities/set-private-queue-mode.dto.entity';

export function setPrivateQueueModeDtoBuilder(): IBuilder<SetPrivateQueueModeDto> {
  return new Builder<SetPrivateQueueModeDto>()
    .with('mode', faker.helpers.arrayElement(['off', 'links', 'shared']))
    .with('timestamp', Math.floor(Date.now() / 1_000))
    .with('signature', faker.string.hexadecimal({ length: 130 }) as Hex);
}
