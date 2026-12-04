import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_WHEN_PASSWORD_CHANGE_REQUIRED_KEY } from '../decorators/allow-when-password-change-required.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  PASSWORD_CHANGE_REQUIRED_CODE,
  PasswordChangeRequiredException,
} from '../exceptions/password-change-required.exception';
import { RequestUser } from '../interfaces/request-user.interface';
import { RoleName } from '../../users/entities/role.entity';
import { PasswordChangeRequiredGuard } from './password-change-required.guard';

describe('PasswordChangeRequiredGuard', () => {
  let guard: PasswordChangeRequiredGuard;
  let metadata: Record<string, boolean | undefined>;

  const user = (mustChangePassword?: boolean): RequestUser => ({
    id: 'user-1',
    email: 'user@example.com',
    roles: [RoleName.VIEWER],
    mustChangePassword,
  });

  const buildContext = (
    requestUser?: RequestUser,
    type: string = 'http',
  ): ExecutionContext =>
    ({
      getType: () => type,
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user: requestUser }),
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    metadata = {};
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => metadata[key]),
    };
    guard = new PasswordChangeRequiredGuard(reflector as unknown as Reflector);
  });

  it('throws a 403 PasswordChangeRequired for a user flagged mustChangePassword', () => {
    const context = buildContext(user(true));

    expect(() => guard.canActivate(context)).toThrow(
      PasswordChangeRequiredException,
    );
    try {
      guard.canActivate(context);
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      const exception = error as ForbiddenException;
      expect(exception.getStatus()).toBe(403);
      expect(exception.getResponse()).toMatchObject({
        statusCode: 403,
        error: PASSWORD_CHANGE_REQUIRED_CODE,
      });
    }
  });

  it('allows a user whose mustChangePassword is false', () => {
    expect(guard.canActivate(buildContext(user(false)))).toBe(true);
  });

  it('allows a user whose mustChangePassword is absent', () => {
    expect(guard.canActivate(buildContext(user(undefined)))).toBe(true);
  });

  it('allows a flagged user onto a route marked @AllowWhenPasswordChangeRequired()', () => {
    metadata[ALLOW_WHEN_PASSWORD_CHANGE_REQUIRED_KEY] = true;

    expect(guard.canActivate(buildContext(user(true)))).toBe(true);
  });

  it('lets a @Public() route through, where there is no user to inspect', () => {
    metadata[IS_PUBLIC_KEY] = true;

    expect(guard.canActivate(buildContext(undefined))).toBe(true);
  });

  it('does not reject an unauthenticated request itself; that is JwtAuthGuard’s job', () => {
    expect(guard.canActivate(buildContext(undefined))).toBe(true);
  });

  it('ignores non-HTTP contexts, which carry no JWT user', () => {
    expect(guard.canActivate(buildContext(user(true), 'rpc'))).toBe(true);
  });

  it('resolves both opt-outs from the handler and the class', () => {
    const getAllAndOverride = jest.fn().mockReturnValue(undefined);
    const handler = () => undefined;
    class Controller {}
    const context = {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => Controller,
      switchToHttp: () => ({ getRequest: () => ({ user: user(false) }) }),
    } as unknown as ExecutionContext;
    const spied = new PasswordChangeRequiredGuard({
      getAllAndOverride,
    } as unknown as Reflector);

    spied.canActivate(context);

    expect(getAllAndOverride).toHaveBeenCalledWith(IS_PUBLIC_KEY, [
      handler,
      Controller,
    ]);
    expect(getAllAndOverride).toHaveBeenCalledWith(
      ALLOW_WHEN_PASSWORD_CHANGE_REQUIRED_KEY,
      [handler, Controller],
    );
  });
});
