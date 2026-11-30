import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '@/__tests__/builder';
import { TransactionEventType } from '@/modules/hooks/routes/entities/event-type.entity';
import type { PrivateQueueUpdatedEvent } from '@/modules/hooks/routes/entities/schemas/private-queue-updated.schema';

export function privateQueueUpdatedEventBuilder(): IBuilder<PrivateQueueUpdatedEvent> {
  return new Builder<PrivateQueueUpdatedEvent>()
    .with('type', TransactionEventType.PRIVATE_QUEUE_UPDATED)
    .with('address', getAddress(faker.finance.ethereumAddress()))
    .with('chainId', faker.string.numeric());
}
