import { ForbiddenException } from '@nestjs/common';

export const PASSWORD_CHANGE_REQUIRED_CODE = 'PasswordChangeRequired';

export class PasswordChangeRequiredException extends ForbiddenException {
  constructor() {
    super({
      statusCode: 403,
      error: PASSWORD_CHANGE_REQUIRED_CODE,
      message: 'You must change your password before you can continue',
    });
  }
}
