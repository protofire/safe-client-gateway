import { z } from 'zod';
import { AddressSchema } from '@/validation/entities/schemas/address.schema';
import type { Address, Hex } from 'viem';

export const PrivateQueueModeSchema = z.enum(['off', 'links', 'shared']);

export type PrivateQueueMode = z.infer<typeof PrivateQueueModeSchema>;

export const PrivateQueueEnforcementSchema = z.enum(['off', 'log', 'enforce']);

export type PrivateQueueEnforcement = z.infer<
  typeof PrivateQueueEnforcementSchema
>;

export const PrivateQueueModeRecordSchema = z.object({
  address: AddressSchema,
  mode: PrivateQueueModeSchema,
  enabledAt: z.coerce.date().nullable(),
  updatedBy: AddressSchema.nullable(),
  timestamp: z.number().int().nonnegative(),
  modified: z.coerce.date().nullable(),
});

export type PrivateQueueModeRecord = z.infer<
  typeof PrivateQueueModeRecordSchema
>;

export type PrivateQueueModeUpdate = {
  mode: PrivateQueueMode;
  updatedBy: Address;
  timestamp: number;
  signature: Hex;
};
