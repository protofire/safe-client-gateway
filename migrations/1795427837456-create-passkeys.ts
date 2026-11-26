import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePasskeys1795427837456 implements MigrationInterface {
  name = 'CreatePasskeys1795427837456';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE passkeys (
        rp_id VARCHAR(253) NOT NULL,
        raw_id VARCHAR(1364) NOT NULL,
        signer_address VARCHAR(42) NOT NULL,
        x VARCHAR(66) NOT NULL,
        y VARCHAR(66) NOT NULL,
        verifiers VARCHAR(66) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT PK_passkeys_rp_id_raw_id PRIMARY KEY (rp_id, raw_id)
      );`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_passkeys_rp_id_signer_address ON passkeys (rp_id, signer_address);`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS passkeys;`);
  }
}
