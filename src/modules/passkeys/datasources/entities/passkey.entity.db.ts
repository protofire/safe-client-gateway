import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { Address, Hex } from 'viem';
import {
  CHAIN_ID_MAX_LENGTH,
  COORDINATE_LENGTH,
  RAW_ID_MAX_LENGTH,
  RP_ID_MAX_LENGTH,
  VERIFIERS_MAX_LENGTH,
} from '@/modules/passkeys/domain/passkeys.constants';

@Entity('passkeys')
export class Passkey {
  @PrimaryColumn({
    name: 'rp_id',
    type: 'varchar',
    length: RP_ID_MAX_LENGTH,
    primaryKeyConstraintName: 'PK_passkeys_rp_id_raw_id',
  })
  rpId!: string;

  @PrimaryColumn({
    name: 'raw_id',
    type: 'varchar',
    length: RAW_ID_MAX_LENGTH,
    primaryKeyConstraintName: 'PK_passkeys_rp_id_raw_id',
  })
  rawId!: string;

  @Column({ name: 'signer_address', type: 'varchar', length: 42 })
  signerAddress!: Address;

  @Column({ type: 'varchar', length: COORDINATE_LENGTH })
  x!: Hex;

  @Column({ type: 'varchar', length: COORDINATE_LENGTH })
  y!: Hex;

  @Column({ type: 'varchar', length: VERIFIERS_MAX_LENGTH })
  verifiers!: string;

  @Column({ name: 'chain_id', type: 'varchar', length: CHAIN_ID_MAX_LENGTH })
  chainId!: string;

  @Column({
    name: 'created_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
    update: false,
  })
  createdAt!: Date;
}
