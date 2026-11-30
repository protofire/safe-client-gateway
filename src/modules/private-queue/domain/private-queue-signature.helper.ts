import { type Address, type Hex, recoverTypedDataAddress, size } from 'viem';
import type { PrivateQueueMode } from '@/modules/private-queue/domain/entities/private-queue-mode.entity';

const ECDSA_SIGNATURE_SIZE = 65;

const PRIVATE_QUEUE_MODE_TYPES = {
  PrivateQueueMode: [
    { name: 'safe', type: 'address' },
    { name: 'mode', type: 'string' },
    { name: 'timestamp', type: 'uint256' },
  ],
} as const;

type PrivateQueueModeSwitch = {
  chainId: string;
  safe: Address;
  mode: PrivateQueueMode;
  timestamp: number;
};

export function getPrivateQueueModeTypedData(args: PrivateQueueModeSwitch): {
  domain: { name: string; version: string; chainId: number };
  types: typeof PRIVATE_QUEUE_MODE_TYPES;
  primaryType: 'PrivateQueueMode';
  message: { safe: Address; mode: PrivateQueueMode; timestamp: bigint };
} {
  return {
    domain: {
      name: 'Private queue',
      version: '1',
      chainId: Number(args.chainId),
    },
    types: PRIVATE_QUEUE_MODE_TYPES,
    primaryType: 'PrivateQueueMode',
    message: {
      safe: args.safe,
      mode: args.mode,
      timestamp: BigInt(args.timestamp),
    },
  };
}

/**
 * Recovers the signer of a private queue mode switch. Only EOA (ECDSA)
 * signatures are supported.
 *
 * @throws if the signature is not a recoverable ECDSA signature
 */
export async function verifyPrivateQueueModeSignature(
  args: PrivateQueueModeSwitch & { signature: Hex },
): Promise<Address> {
  if (size(args.signature) !== ECDSA_SIGNATURE_SIZE) {
    throw new Error('Only EOA signatures are supported');
  }
  return recoverTypedDataAddress({
    ...getPrivateQueueModeTypedData(args),
    signature: args.signature,
  });
}
