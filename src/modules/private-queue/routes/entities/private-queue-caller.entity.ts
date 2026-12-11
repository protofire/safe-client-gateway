import type { Response } from 'express';
import type { AuthPayload } from '@/modules/auth/domain/entities/auth-payload.entity';
import { setPrivateQueueCacheHeaders } from '@/modules/private-queue/routes/private-queue-cache-control.interceptor';

export type PrivateQueueCaller = {
  authPayload: AuthPayload;
  /**
   * Keeps the response out of shared caches, for responses about the queue
   * of a private Safe.
   */
  setPrivateCacheHeaders: () => void;
};

export function toPrivateQueueCaller(
  authPayload: AuthPayload,
  response: Response,
): PrivateQueueCaller {
  return {
    authPayload,
    setPrivateCacheHeaders: (): void => {
      setPrivateQueueCacheHeaders(response);
    },
  };
}
