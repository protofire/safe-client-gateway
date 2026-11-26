import { DataSource } from 'typeorm';
import { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';
import {
  buildFindRawIdsBySignerQuery,
  buildInsertOrIgnoreQuery,
} from '@/modules/passkeys/domain/passkeys.repository';
import { GetRawIdsBySignerParamsSchema } from '@/modules/passkeys/routes/entities/passkey.dto.entity';
import {
  createPasskeyDtoBuilder,
  PASSKEY_VECTORS,
} from '@/modules/passkeys/routes/entities/__tests__/create-passkey.dto.builder';

// Never initialized: no database connection is opened.
const dataSource = new DataSource({
  type: 'postgres',
  entities: [Passkey],
});

beforeAll(async () => {
  // shortcut: calls protected buildMetadatas, re-check on TypeORM upgrades.
  await dataSource['buildMetadatas']();
});

describe('buildInsertOrIgnoreQuery', () => {
  it('should ignore conflicts and return the inserted key', () => {
    const sql = buildInsertOrIgnoreQuery(
      dataSource.getRepository(Passkey),
      createPasskeyDtoBuilder().build(),
    ).getSql();

    expect(sql).toContain('ON CONFLICT DO NOTHING');
    expect(sql).toContain('RETURNING "rp_id"');
  });
});

describe('buildFindRawIdsBySignerQuery', () => {
  it('should select the credential ids by relying party id and normalised passkey signer address', () => {
    const params = GetRawIdsBySignerParamsSchema.parse({
      rpId: 'localhost',
      signerAddress: PASSKEY_VECTORS[0].signerAddress.toLowerCase(),
    });

    const [sql, parameters] = buildFindRawIdsBySignerQuery(
      dataSource.getRepository(Passkey),
      params,
    ).getQueryAndParameters();

    expect(sql).toContain('SELECT "passkey"."raw_id"');
    expect(sql).toContain('"passkey"."rp_id" = $1');
    expect(sql).toContain('"passkey"."signer_address" = $2');
    expect(sql).not.toContain('LIMIT');
    expect(parameters).toEqual([
      'localhost',
      '0x82cca5cfC75Ea14A540437E828cC6D479f965387',
    ]);
  });
});
