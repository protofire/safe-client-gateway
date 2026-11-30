import { Inject, Injectable } from '@nestjs/common';
import type {
  InsertQueryBuilder,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { PostgresDatabaseService } from '@/datasources/db/v2/postgres-database.service';
import { Passkey } from '@/modules/passkeys/datasources/entities/passkey.entity.db';
import type { IPasskeysRepository } from '@/modules/passkeys/domain/passkeys.repository.interface';

export function buildInsertOrIgnoreQuery(
  repository: Repository<Passkey>,
  passkey: Omit<Passkey, 'createdAt'>,
): InsertQueryBuilder<Passkey> {
  // returning() takes entity property paths, not column names.
  return repository
    .createQueryBuilder()
    .insert()
    .values(passkey)
    .orIgnore()
    .returning(['rpId']);
}

export function buildFindRawIdsBySignerQuery(
  repository: Repository<Passkey>,
  args: Pick<Passkey, 'rpId' | 'signerAddress'>,
): SelectQueryBuilder<Passkey> {
  return repository
    .createQueryBuilder('passkey')
    .select('passkey.rawId', 'rawId')
    .where({ rpId: args.rpId, signerAddress: args.signerAddress });
}

@Injectable()
export class PasskeysRepository implements IPasskeysRepository {
  public constructor(
    @Inject(PostgresDatabaseService)
    private readonly postgresDatabaseService: PostgresDatabaseService,
  ) {}

  public async insertOrGet(
    passkey: Omit<Passkey, 'createdAt'>,
  ): Promise<{ created: boolean; passkey: Passkey }> {
    const repository =
      await this.postgresDatabaseService.getRepository(Passkey);
    // ON CONFLICT DO NOTHING waits for a concurrent insert of the same key to settle,
    // so the row is committed and readable whenever no row is returned here.
    const result = await buildInsertOrIgnoreQuery(
      repository,
      passkey,
    ).execute();
    const stored = await repository.findOneByOrFail({
      rpId: passkey.rpId,
      rawId: passkey.rawId,
    });
    return {
      created: Array.isArray(result.raw) && result.raw.length === 1,
      passkey: stored,
    };
  }

  public async findOne(
    args: Pick<Passkey, 'rpId' | 'rawId'>,
  ): Promise<Passkey | null> {
    const repository =
      await this.postgresDatabaseService.getRepository(Passkey);
    return repository.findOneBy({ rpId: args.rpId, rawId: args.rawId });
  }

  public async findRawIdsBySigner(
    args: Pick<Passkey, 'rpId' | 'signerAddress'>,
  ): Promise<Array<string>> {
    const repository =
      await this.postgresDatabaseService.getRepository(Passkey);
    const rows = await buildFindRawIdsBySignerQuery(
      repository,
      args,
    ).getRawMany<Pick<Passkey, 'rawId'>>();
    return rows.map((row) => row.rawId);
  }
}
