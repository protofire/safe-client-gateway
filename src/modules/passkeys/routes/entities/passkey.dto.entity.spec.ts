import {
  CreatePasskeySchema,
  GetPasskeyParamsSchema,
  GetRawIdsBySignerParamsSchema,
} from '@/modules/passkeys/routes/entities/passkey.dto.entity';
import {
  createPasskeyDtoBuilder,
  PASSKEY_VECTORS,
} from '@/modules/passkeys/routes/entities/__tests__/create-passkey.dto.builder';

describe('CreatePasskeySchema', () => {
  it.each(PASSKEY_VECTORS)('should accept a valid registration', (vector) => {
    const dto = createPasskeyDtoBuilder(vector).build();

    expect(CreatePasskeySchema.safeParse(dto)).toEqual({
      success: true,
      data: dto,
    });
  });

  it('should normalize rpId, x, y and verifiers to lowercase and checksum signerAddress', () => {
    const dto = createPasskeyDtoBuilder().build();

    const result = CreatePasskeySchema.safeParse({
      ...dto,
      rpId: 'LocalHost',
      x: `0x${dto.x.slice(2).toUpperCase()}`,
      y: `0x${dto.y.slice(2).toUpperCase()}`,
      verifiers: dto.verifiers.toUpperCase().replace('0X', '0x'),
      signerAddress: dto.signerAddress.toLowerCase(),
    });

    expect(result).toEqual({ success: true, data: dto });
  });

  it('should reject unknown keys', () => {
    const dto = createPasskeyDtoBuilder().build();

    expect(CreatePasskeySchema.safeParse({ ...dto, extra: 1 }).success).toBe(
      false,
    );
  });

  it('should reject a chainId', () => {
    const dto = createPasskeyDtoBuilder().build();

    expect(
      CreatePasskeySchema.safeParse({ ...dto, chainId: '84532' }).success,
    ).toBe(false);
  });

  it.each(['rpId', 'rawId', 'x', 'y', 'verifiers', 'signerAddress'])(
    'should require %s',
    (key) => {
      const dto: Record<string, unknown> = {
        ...createPasskeyDtoBuilder().build(),
      };
      delete dto[key];

      expect(CreatePasskeySchema.safeParse(dto).success).toBe(false);
    },
  );

  it.each([
    ['short', '0x1234'],
    ['65 digits', `0x${'1'.repeat(65)}`],
    ['missing 0x', '1'.repeat(64)],
    ['non-hex', `0x${'g'.repeat(64)}`],
  ])('should reject a %s coordinate', (_, x) => {
    const dto = createPasskeyDtoBuilder().build();

    expect(CreatePasskeySchema.safeParse({ ...dto, x }).success).toBe(false);
  });

  it('should reject an off-curve point', () => {
    const dto = createPasskeyDtoBuilder().build();
    const y = `0x${(BigInt(dto.y) + 1n).toString(16).padStart(64, '0')}`;

    const result = CreatePasskeySchema.safeParse({ ...dto, y });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['x'],
        message: 'Invalid P-256 public key',
      }),
    ]);
  });

  it('should reject the zero point', () => {
    const dto = createPasskeyDtoBuilder().build();
    const zero = `0x${'0'.repeat(64)}`;

    expect(
      CreatePasskeySchema.safeParse({ ...dto, x: zero, y: zero }).success,
    ).toBe(false);
  });

  it('should reject x >= p', () => {
    const dto = createPasskeyDtoBuilder().build();

    expect(
      CreatePasskeySchema.safeParse({ ...dto, x: `0x${'f'.repeat(64)}` })
        .success,
    ).toBe(false);
  });

  it.each([
    '0x100c2b78104907f722dabac4c69f826a522b2754de5',
    '0x0100c2b78104907f722dabac4c69f826a522b2754de4',
    '0xc2b78104907f722dabac4c69f826a522b2754de4',
  ])('should reject verifiers %s', (verifiers) => {
    const dto = createPasskeyDtoBuilder().build();

    const result = CreatePasskeySchema.safeParse({ ...dto, verifiers });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe('Unsupported verifiers');
  });

  it('should reject a signerAddress that does not match getSigner', () => {
    const dto = createPasskeyDtoBuilder().build();

    const result = CreatePasskeySchema.safeParse({
      ...dto,
      signerAddress: PASSKEY_VECTORS[1].signerAddress,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['signerAddress'],
        message: 'signerAddress does not match the passkey signer',
      }),
    ]);
  });

  it('should reject an invalid signerAddress', () => {
    const dto = createPasskeyDtoBuilder().build();

    expect(
      CreatePasskeySchema.safeParse({ ...dto, signerAddress: '0x1234' })
        .success,
    ).toBe(false);
  });

  it.each([
    ['padded', 'AQ=='],
    ['non-canonical', 'AR'],
    ['empty', ''],
    ['too long', Buffer.alloc(1024, 1).toString('base64url')],
    ['invalid chars', 'a+b/'],
  ])('should reject a %s rawId', (_, rawId) => {
    const dto = createPasskeyDtoBuilder().build();

    expect(CreatePasskeySchema.safeParse({ ...dto, rawId }).success).toBe(
      false,
    );
  });

  it('should not echo input values in issues', () => {
    const dto = createPasskeyDtoBuilder().build();

    const result = CreatePasskeySchema.safeParse({
      ...dto,
      rawId: 'AQ==',
      x: '0xzz',
    });

    expect(JSON.stringify(result.error?.issues)).not.toContain('AQ==');
    expect(JSON.stringify(result.error?.issues)).not.toContain('0xzz');
  });
});

describe('GetPasskeyParamsSchema', () => {
  it('should accept and lowercase rpId', () => {
    expect(
      GetPasskeyParamsSchema.safeParse({ rpId: 'LocalHost', rawId: 'AQ' }),
    ).toEqual({ success: true, data: { rpId: 'localhost', rawId: 'AQ' } });
  });

  it.each([
    { rpId: 'localhost', rawId: 'AQ==' },
    { rpId: '', rawId: 'AQ' },
    { rpId: 'a'.repeat(254), rawId: 'AQ' },
  ])('should reject %o', (params) => {
    expect(GetPasskeyParamsSchema.safeParse(params).success).toBe(false);
  });
});

describe('GetRawIdsBySignerParamsSchema', () => {
  const { signerAddress } = PASSKEY_VECTORS[0];

  it.each([signerAddress.toLowerCase(), signerAddress])(
    'should give the checksummed passkey signer address for %s',
    (value) => {
      expect(
        GetRawIdsBySignerParamsSchema.safeParse({
          rpId: 'LocalHost',
          signerAddress: value,
        }),
      ).toEqual({ success: true, data: { rpId: 'localhost', signerAddress } });
    },
  );

  it.each([
    { rpId: 'localhost', signerAddress: '0x1234' },
    { rpId: 'localhost', signerAddress: `0x${'g'.repeat(40)}` },
    { rpId: 'localhost', signerAddress: 'not-an-address' },
    { rpId: '', signerAddress },
  ])('should reject %o', (params) => {
    expect(GetRawIdsBySignerParamsSchema.safeParse(params).success).toBe(false);
  });
});
