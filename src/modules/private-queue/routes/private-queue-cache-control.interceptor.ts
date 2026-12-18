import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Observable } from 'rxjs';

/**
 * Responses that depend on the caller's session must not be stored by shared
 * caches. The global CacheControlInterceptor does not overwrite it.
 */
export function setPrivateQueueCacheHeaders(response: Response): void {
  response.setHeader('Cache-Control', 'private, no-store');
  response.vary('Cookie');
}

/**
 * Sets the headers before the handler runs so error responses carry them too.
 */
@Injectable()
export class PrivateQueueCacheControlInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    setPrivateQueueCacheHeaders(context.switchToHttp().getResponse());
    return next.handle();
  }
}
