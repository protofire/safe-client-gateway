import { z } from 'zod';
import { AddressSchema } from '@/validation/entities/schemas/address.schema';

export const MAX_SCREENED_ADDRESSES = 20;

export const SanctionsScreenDtoSchema = z.object({
  addresses: z.array(AddressSchema).min(1).max(MAX_SCREENED_ADDRESSES),
  // Caller label for the audit event, e.g. "safenet-check"
  source: z.string().trim().min(1).max(64),
});
