import {
  concat,
  encodeAbiParameters,
  getContractAddress,
  parseAbiParameters,
  zeroHash,
  type Address,
  type Hex,
} from 'viem';
import {
  P256_B,
  P256_P,
  RAW_ID_MAX_BYTES,
  RAW_ID_MAX_LENGTH,
  SAFE_WEBAUTHN_SIGNER_FACTORY_ADDRESS,
  SAFE_WEBAUTHN_SIGNER_PROXY_CREATION_CODE,
  SAFE_WEBAUTHN_SIGNER_SINGLETON_ADDRESS,
} from '@/modules/passkeys/domain/passkeys.constants';

const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

/**
 * Mirrors SafeWebAuthnSignerFactory(v0.2.1).getSigner: CREATE2 with salt
 * bytes32(0) over the proxy creation code ++ abi.encode(singleton, x, y, verifiers).
 */
export function getSigner(args: {
  x: Hex;
  y: Hex;
  verifiers: string;
}): Address {
  return getContractAddress({
    opcode: 'CREATE2',
    from: SAFE_WEBAUTHN_SIGNER_FACTORY_ADDRESS,
    salt: zeroHash,
    bytecode: concat([
      SAFE_WEBAUTHN_SIGNER_PROXY_CREATION_CODE,
      encodeAbiParameters(
        parseAbiParameters('address, uint256, uint256, uint176'),
        [
          SAFE_WEBAUTHN_SIGNER_SINGLETON_ADDRESS,
          BigInt(args.x),
          BigInt(args.y),
          BigInt(args.verifiers),
        ],
      ),
    ]),
  });
}

export function isOnP256Curve(x: bigint, y: bigint): boolean {
  if (x <= 0n || x >= P256_P || y <= 0n || y >= P256_P) {
    return false;
  }
  return (y * y - (x * x * x - 3n * x + P256_B)) % P256_P === 0n;
}

export function isCanonicalRawId(value: string): boolean {
  if (value.length > RAW_ID_MAX_LENGTH || !BASE64URL_REGEX.test(value)) {
    return false;
  }
  const bytes = Buffer.from(value, 'base64url');
  return (
    bytes.length >= 1 &&
    bytes.length <= RAW_ID_MAX_BYTES &&
    bytes.toString('base64url') === value
  );
}
