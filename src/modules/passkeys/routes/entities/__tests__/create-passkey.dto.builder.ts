import { faker } from '@faker-js/faker';
import { Builder, type IBuilder } from '@/__tests__/builder';
import type { CreatePasskeyDto } from '@/modules/passkeys/routes/entities/passkey.dto.entity';

// On-chain verified SafeWebAuthnSignerProxy keys (public keys only)
export const PASSKEY_VECTORS = [
  {
    x: '0xb3420f21532cdc8f89e956cfc38605b41b5c10133ad3e838458b673fc7f267c6',
    y: '0x3db04ba57891f002d744b59b29f4f6d7f9cfa4d62ae64e25512a3de25881e611',
    signerAddress: '0x82cca5cfC75Ea14A540437E828cC6D479f965387',
  },
  {
    x: '0x89f3b0b1d7a32e4ca87af79d773e7d82f7c37c7ff95052d1d74b8159fb535f2b',
    y: '0xa35b180cc83dc0ac03493a6adadc5fa9c9a36876e11589a05bee382732194d5c',
    signerAddress: '0x55CE7d01789219Cbe5Be012d0F1abeF01952A7f8',
  },
] as const;

export function createPasskeyDtoBuilder(
  vector: (typeof PASSKEY_VECTORS)[number] = PASSKEY_VECTORS[0],
): IBuilder<CreatePasskeyDto> {
  return new Builder<CreatePasskeyDto>()
    .with('rpId', 'localhost')
    .with(
      'rawId',
      Buffer.from(faker.string.alphanumeric(32)).toString('base64url'),
    )
    .with('x', vector.x)
    .with('y', vector.y)
    .with('verifiers', '0x100c2b78104907f722dabac4c69f826a522b2754de4')
    .with('signerAddress', vector.signerAddress)
    .with('chainId', '84532');
}
