import { z } from 'zod';
import { TransactionEventType } from '@/modules/hooks/routes/entities/event-type.entity';
import { HookEventBaseSchema } from '@/modules/hooks/routes/entities/schemas/hook-event-base.schema';

// Sent instead of per-transaction events for Safes with a private queue
export const PrivateQueueUpdatedEventSchema = HookEventBaseSchema.extend({
  type: z.literal(TransactionEventType.PRIVATE_QUEUE_UPDATED),
});

export type PrivateQueueUpdatedEvent = z.infer<
  typeof PrivateQueueUpdatedEventSchema
>;
