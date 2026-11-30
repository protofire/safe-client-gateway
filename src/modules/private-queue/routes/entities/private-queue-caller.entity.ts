import type { Response } from 'express';
import { AuthPayload } from '@/modules/auth/domain/entities/auth-payload.entity';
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

/**
 * A caller without a session and without an HTTP response of its own, e.g. an
 * MCP tool: it reads Safes as an anonymous caller, so a private queue stays
 * hidden from it.
 */
export function anonymousPrivateQueueCaller(): PrivateQueueCaller {
  return {
    authPayload: new AuthPayload(),
    setPrivateCacheHeaders: (): void => {},
  };
}
