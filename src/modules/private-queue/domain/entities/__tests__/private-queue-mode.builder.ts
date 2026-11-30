import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '@/__tests__/builder';
import type { PrivateQueueModeRecord } from '@/modules/private-queue/domain/entities/private-queue-mode.entity';

export function privateQueueModeRecordBuilder(): IBuilder<PrivateQueueModeRecord> {
  return new Builder<PrivateQueueModeRecord>()
    .with('address', getAddress(faker.finance.ethereumAddress()))
    .with('mode', faker.helpers.arrayElement(['off', 'links', 'shared']))
    .with('enabledAt', faker.date.recent())
    .with('updatedBy', getAddress(faker.finance.ethereumAddress()))
    .with('timestamp', faker.number.int({ min: 1, max: 1_700_000_000 }))
    .with('modified', faker.date.recent());
}
