import { faker } from '@faker-js/faker';
import { type Address, getAddress } from 'viem';
import { privateQueueUpdatedEventBuilder } from '@/modules/hooks/routes/entities/__tests__/private-queue-updated.builder';
import { EventSchema } from '@/modules/hooks/routes/entities/schemas/event.schema';
import { PrivateQueueUpdatedEventSchema } from '@/modules/hooks/routes/entities/schemas/private-queue-updated.schema';

describe('PrivateQueueUpdatedEventSchema', () => {
  it('should validate a PRIVATE_QUEUE_UPDATED event', () => {
    const event = privateQueueUpdatedEventBuilder().build();

    const result = PrivateQueueUpdatedEventSchema.safeParse(event);

    expect(result.success).toBe(true);
  });

  it('should be part of the event schema', () => {
    const event = privateQueueUpdatedEventBuilder().build();

    const result = EventSchema.safeParse(event);

    expect(result.success && result.data).toEqual(event);
  });

  it('should checksum the address', () => {
    const nonChecksummedAddress = faker.finance.ethereumAddress().toLowerCase();
    const event = privateQueueUpdatedEventBuilder()
      .with('address', nonChecksummedAddress as Address)
      .build();

    const result = PrivateQueueUpdatedEventSchema.safeParse(event);

    expect(result.success && result.data.address).toBe(
      getAddress(nonChecksummedAddress),
    );
  });

  it('should not allow a missing address', () => {
    const event = privateQueueUpdatedEventBuilder().build();
    // @ts-expect-error - inferred types don't allow optional fields
    delete event.address;

    const result = PrivateQueueUpdatedEventSchema.safeParse(event);

    expect(!result.success && result.error.issues[0].path).toEqual(['address']);
  });
});
