import {
  getSigner,
  isCanonicalRawId,
  isOnP256Curve,
} from '@/modules/passkeys/domain/passkey-signer';
import {
  P256_P,
  PASSKEY_VERIFIERS,
} from '@/modules/passkeys/domain/passkeys.constants';
import { PASSKEY_VECTORS } from '@/modules/passkeys/routes/entities/__tests__/create-passkey.dto.builder';

describe('passkey-signer', () => {
  describe('getSigner', () => {
    it.each(PASSKEY_VECTORS)(
      'should reproduce the on-chain signer $signerAddress',
      ({ x, y, signerAddress }) => {
        expect(getSigner({ x, y, verifiers: PASSKEY_VERIFIERS })).toBe(
          signerAddress,
        );
      },
    );

    it('should depend on verifiers', () => {
      const { x, y, signerAddress } = PASSKEY_VECTORS[0];
      expect(
        getSigner({
          x,
          y,
          verifiers: '0x100c2b78104907f722dabac4c69f826a522b2754de5',
        }),
      ).not.toBe(signerAddress);
    });
  });

  describe('isOnP256Curve', () => {
    it.each(PASSKEY_VECTORS)('should accept a valid point', ({ x, y }) => {
      expect(isOnP256Curve(BigInt(x), BigInt(y))).toBe(true);
    });

    it('should reject an off-curve point', () => {
      const { x, y } = PASSKEY_VECTORS[0];
      expect(isOnP256Curve(BigInt(x), BigInt(y) + 1n)).toBe(false);
    });

    it('should reject zero coordinates', () => {
      const { x, y } = PASSKEY_VECTORS[0];
      expect(isOnP256Curve(0n, 0n)).toBe(false);
      expect(isOnP256Curve(0n, BigInt(y))).toBe(false);
      expect(isOnP256Curve(BigInt(x), 0n)).toBe(false);
    });

    it('should reject coordinates >= p', () => {
      const { x, y } = PASSKEY_VECTORS[0];
      // Congruent to a valid point mod p but not reduced
      expect(isOnP256Curve(BigInt(x) + P256_P, BigInt(y))).toBe(false);
      expect(isOnP256Curve(BigInt(x), BigInt(y) + P256_P)).toBe(false);
      expect(isOnP256Curve(P256_P, BigInt(y))).toBe(false);
    });
  });

  describe('isCanonicalRawId', () => {
    it('should accept canonical unpadded base64url', () => {
      expect(
        isCanonicalRawId(Buffer.from([0xfb, 0xff]).toString('base64url')),
      ).toBe(true);
      expect(isCanonicalRawId('AQ')).toBe(true);
    });

    it('should accept 1023 bytes and reject 1024 bytes', () => {
      expect(
        isCanonicalRawId(Buffer.alloc(1023, 1).toString('base64url')),
      ).toBe(true);
      expect(
        isCanonicalRawId(Buffer.alloc(1024, 1).toString('base64url')),
      ).toBe(false);
    });

    it.each([
      ['empty', ''],
      ['padded', 'AQ=='],
      ['non-canonical trailing bits', 'AR'],
      ['impossible length', 'AQIDB'],
      ['standard base64 chars', 'a+b/'],
      ['whitespace', 'AQ '],
      ['dot', 'AQ.A'],
    ])('should reject %s', (_, value) => {
      expect(isCanonicalRawId(value)).toBe(false);
    });
  });
});
