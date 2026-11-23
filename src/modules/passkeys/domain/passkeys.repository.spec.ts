import { DataSource } from 'typeorm';
import { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';
import { buildInsertOrIgnoreQuery } from '@/modules/passkeys/domain/passkeys.repository';
import { createPasskeyDtoBuilder } from '@/modules/passkeys/routes/entities/__tests__/create-passkey.dto.builder';

describe('buildInsertOrIgnoreQuery', () => {
  it('should ignore conflicts and return the inserted key', async () => {
    // Never initialized: no database connection is opened.
    // shortcut: calls protected buildMetadatas, re-check on TypeORM upgrades.
    const dataSource = new DataSource({
      type: 'postgres',
      entities: [Passkey],
    });
    await dataSource['buildMetadatas']();

    const sql = buildInsertOrIgnoreQuery(
      dataSource.getRepository(Passkey),
      createPasskeyDtoBuilder().build(),
    ).getSql();

    expect(sql).toContain('ON CONFLICT DO NOTHING');
    expect(sql).toContain('RETURNING "rp_id"');
  });
});
