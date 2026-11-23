import type { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';

export const IPasskeysRepository = Symbol('IPasskeysRepository');

export interface IPasskeysRepository {
  /**
   * Inserts the passkey unless (rpId, rawId) already exists, then returns the stored row.
   * `created` is true only if this call inserted the row.
   */
  insertOrGet(
    passkey: Omit<Passkey, 'createdAt'>,
  ): Promise<{ created: boolean; passkey: Passkey }>;

  findOne(args: Pick<Passkey, 'rpId' | 'rawId'>): Promise<Passkey | null>;
}
