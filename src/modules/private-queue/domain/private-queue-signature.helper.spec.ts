import { faker } from '@faker-js/faker';
import { getAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  getPrivateQueueModeTypedData,
  verifyPrivateQueueModeSignature,
} from '@/modules/private-queue/domain/private-queue-signature.helper';

describe('verifyPrivateQueueModeSignature', () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const args = {
    chainId: '137',
    safe: getAddress(faker.finance.ethereumAddress()),
    mode: 'shared' as const,
    timestamp: 1_732_000_000,
  };

  it('uses the private queue domain and type', () => {
    expect(getPrivateQueueModeTypedData(args)).toEqual({
      domain: { name: 'Private queue', version: '1', chainId: 137 },
      types: {
        PrivateQueueMode: [
          { name: 'safe', type: 'address' },
          { name: 'mode', type: 'string' },
          { name: 'timestamp', type: 'uint256' },
        ],
      },
      primaryType: 'PrivateQueueMode',
      message: { safe: args.safe, mode: 'shared', timestamp: 1_732_000_000n },
    });
  });

  it('recovers the signer', async () => {
    const signature = await account.signTypedData(
      getPrivateQueueModeTypedData(args),
    );

    await expect(
      verifyPrivateQueueModeSignature({ ...args, signature }),
    ).resolves.toBe(account.address);
  });

  it('does not recover the signer for another chain', async () => {
    const signature = await account.signTypedData(
      getPrivateQueueModeTypedData({ ...args, chainId: '1' }),
    );

    await expect(
      verifyPrivateQueueModeSignature({ ...args, signature }),
    ).resolves.not.toBe(account.address);
  });

  it('throws for a signature that is not an EOA signature', async () => {
    const signature = faker.string.hexadecimal({ length: 260 }) as Hex;

    await expect(
      verifyPrivateQueueModeSignature({ ...args, signature }),
    ).rejects.toThrow('Only EOA signatures are supported');
  });
});
