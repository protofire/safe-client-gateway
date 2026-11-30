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

  /**
   * Returns every rawId stored for the passkey signer under the rpId, with no limit:
   * anyone can register a public key under a made-up rawId, so a cut list could hide the real one.
   */
  findRawIdsBySigner(
    args: Pick<Passkey, 'rpId' | 'signerAddress'>,
  ): Promise<Array<string>>;
}
