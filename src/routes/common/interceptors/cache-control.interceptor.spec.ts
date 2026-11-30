import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { Response } from 'express';
import { lastValueFrom, of } from 'rxjs';
import { CacheControlInterceptor } from '@/routes/common/interceptors/cache-control.interceptor';

function responseWith(headers: Record<string, string>): Response {
  return {
    headersSent: false,
    hasHeader: (name: string) => name in headers,
    header: jest.fn((name: string, value: string) => {
      headers[name] = value;
    }),
  } as unknown as Response;
}

function contextFor(response: Response): ExecutionContext {
  return {
    switchToHttp: () => ({ getResponse: () => response }),
  } as ExecutionContext;
}

const next: CallHandler = { handle: () => of(undefined) };

describe('CacheControlInterceptor', () => {
  const target = new CacheControlInterceptor();

  it('sets Cache-Control to no-cache when the route did not set it', async () => {
    const headers: Record<string, string> = {};

    await lastValueFrom(
      await target.intercept(contextFor(responseWith(headers)), next),
    );

    expect(headers['Cache-Control']).toBe('no-cache');
  });

  it('does not overwrite a Cache-Control header set by the route', async () => {
    const headers: Record<string, string> = {
      'Cache-Control': 'private, no-store',
    };
    const response = responseWith(headers);

    await lastValueFrom(await target.intercept(contextFor(response), next));

    expect(headers['Cache-Control']).toBe('private, no-store');
    expect(response.header).not.toHaveBeenCalled();
  });
});
