import type { Request, Response } from 'express';
import { AppError, sendSuccess } from '../common/apiResponse.js';
import type {
  ForgotPasswordInput,
  LoginInput,
  LogoutInput,
  RefreshInput,
  RegisterInput,
  ResendOtpInput,
  ResetPasswordInput,
  VerifyOtpInput,
} from './auth.schema.js';
import { authService } from './auth.service.js';

export class AuthController {
  async register(req: Request, res: Response): Promise<void> {
    const data = await authService.register(req.body as RegisterInput);
    sendSuccess(req, res, data, 201);
  }

  async verifyOtp(req: Request, res: Response): Promise<void> {
    const data = await authService.verifyOtp(req.body as VerifyOtpInput);
    sendSuccess(req, res, data, 200);
  }

  async resendOtp(req: Request, res: Response): Promise<void> {
    const data = await authService.resendOtp(req.body as ResendOtpInput);
    sendSuccess(req, res, data, 200);
  }

  async forgotPassword(req: Request, res: Response): Promise<void> {
    const data = await authService.forgotPassword(
      req.body as ForgotPasswordInput,
      req.ip ?? req.socket.remoteAddress,
    );
    sendSuccess(
      req,
      res,
      {
        ...data,
        message: req.t('auth.forgotPasswordSuccess', {
          defaultValue: 'Đã gửi liên kết đặt lại mật khẩu (hiệu lực 15 phút).',
        }),
      },
      200,
    );
  }

  async resetPassword(req: Request, res: Response): Promise<void> {
    await authService.resetPassword(
      req.body as ResetPasswordInput,
      req.ip ?? req.socket.remoteAddress,
    );
    sendSuccess(
      req,
      res,
      {
        message: req.t('auth.resetPasswordSuccess', {
          defaultValue: 'Đặt lại mật khẩu thành công.',
        }),
      },
      200,
    );
  }

  async login(req: Request, res: Response): Promise<void> {
    const data = await authService.login(req.body as LoginInput);
    sendSuccess(req, res, data, 200);
  }

  async refresh(req: Request, res: Response): Promise<void> {
    const data = await authService.refresh(req.body as RefreshInput);
    sendSuccess(req, res, data, 200);
  }

  async logout(req: Request, res: Response): Promise<void> {
    if (!req.user || !req.accessToken) {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    await authService.logout(
      req.user.id,
      req.accessToken.token,
      req.accessToken.expiresAt,
      req.body as LogoutInput,
    );
    sendSuccess(req, res, { message: req.t('auth.logoutSuccess') }, 200);
  }
}

export const authController = new AuthController();
