import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { SanctionsScreenDtoSchema } from '@/modules/relay/routes/entities/schemas/sanctions-screen.dto.schema';

describe('SanctionsScreenDtoSchema', () => {
  const address = (): string => faker.finance.ethereumAddress();

  it('accepts lowercase and checksummed addresses and checksums them', () => {
    const lower = address().toLowerCase();
    const checksummed = getAddress(address());
    const result = SanctionsScreenDtoSchema.safeParse({
      addresses: [lower, checksummed],
      source: 'safenet-check',
    });
    expect(result.success && result.data).toEqual({
      addresses: [getAddress(lower), checksummed],
      source: 'safenet-check',
    });
  });

  it('accepts 20 addresses', () => {
    expect(
      SanctionsScreenDtoSchema.safeParse({
        addresses: Array.from({ length: 20 }, address),
        source: 'safenet-check',
      }).success,
    ).toBe(true);
  });

  it.each([
    ['too many addresses', { addresses: Array.from({ length: 21 }, address) }],
    ['no addresses', { addresses: [] }],
    ['an invalid address', { addresses: ['0x1234'] }],
    ['missing addresses', { addresses: undefined }],
  ])('rejects %s', (_, overrides) => {
    expect(
      SanctionsScreenDtoSchema.safeParse({
        source: 'safenet-check',
        ...overrides,
      }).success,
    ).toBe(false);
  });

  it.each([
    ['missing', undefined],
    ['empty', '  '],
    ['too long', 'x'.repeat(65)],
  ])('rejects a %s source', (_, source) => {
    expect(
      SanctionsScreenDtoSchema.safeParse({ addresses: [address()], source })
        .success,
    ).toBe(false);
  });
});
