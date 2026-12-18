import type { ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { IAuthRepository } from '@/modules/auth/domain/auth.repository.interface';
import { authPayloadDtoBuilder } from '@/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthController } from '@/modules/auth/routes/auth.controller';
import { AnonymousFallbackAuthGuard } from '@/modules/auth/routes/guards/anonymous-fallback-auth.guard';
import { AuthGuard } from '@/modules/auth/routes/guards/auth.guard';

const authRepository = {
  verifyToken: jest.fn(),
} as jest.MockedObjectDeep<IAuthRepository>;

function contextFor(request: Partial<Request>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as ExecutionContext;
}

describe('AnonymousFallbackAuthGuard', () => {
  let target: AnonymousFallbackAuthGuard;

  beforeEach(() => {
    jest.resetAllMocks();
    target = new AnonymousFallbackAuthGuard(new AuthGuard(authRepository));
  });

  it('attaches the payload of a valid token', () => {
    const authPayload = authPayloadDtoBuilder().build();
    authRepository.verifyToken.mockReturnValue(authPayload);
    const request: Partial<Request> = {
      cookies: { [AuthController.ACCESS_TOKEN_COOKIE_NAME]: 'token' },
    };

    expect(target.canActivate(contextFor(request))).toBe(true);
    expect(authRepository.verifyToken).toHaveBeenCalledWith('token');
    expect(request[AuthGuard.AUTH_PAYLOAD_REQUEST_PROPERTY]).toEqual(
      authPayload,
    );
  });

  it('continues as anonymous with an expired token', () => {
    authRepository.verifyToken.mockImplementation(() => {
      throw new Error('jwt expired');
    });
    const request: Partial<Request> = {
      cookies: { [AuthController.ACCESS_TOKEN_COOKIE_NAME]: 'expired' },
    };

    expect(target.canActivate(contextFor(request))).toBe(true);
    expect(request[AuthGuard.AUTH_PAYLOAD_REQUEST_PROPERTY]).toBeUndefined();
  });

  it('continues as anonymous without a token', () => {
    const request: Partial<Request> = { cookies: {} };

    expect(target.canActivate(contextFor(request))).toBe(true);
    expect(authRepository.verifyToken).not.toHaveBeenCalled();
    expect(request[AuthGuard.AUTH_PAYLOAD_REQUEST_PROPERTY]).toBeUndefined();
  });
});
