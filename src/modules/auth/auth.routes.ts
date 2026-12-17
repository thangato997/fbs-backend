import { Router } from 'express';
import { authenticateJwt } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import { authController } from './auth.controller.js';
import {
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  registerSchema,
  resendOtpSchema,
  resetPasswordSchema,
  verifyOtpSchema,
} from './auth.schema.js';

export const authRouter = Router();

authRouter.post(
  '/register',
  validate({ body: registerSchema }),
  asyncHandler((req, res) => authController.register(req, res)),
);

authRouter.post(
  '/verify-otp',
  validate({ body: verifyOtpSchema }),
  asyncHandler((req, res) => authController.verifyOtp(req, res)),
);

authRouter.post(
  '/resend-otp',
  validate({ body: resendOtpSchema }),
  asyncHandler((req, res) => authController.resendOtp(req, res)),
);

authRouter.post(
  '/forgot-password',
  validate({ body: forgotPasswordSchema }),
  asyncHandler((req, res) => authController.forgotPassword(req, res)),
);

authRouter.post(
  '/reset-password',
  validate({ body: resetPasswordSchema }),
  asyncHandler((req, res) => authController.resetPassword(req, res)),
);

authRouter.post(
  '/login',
  validate({ body: loginSchema }),
  asyncHandler((req, res) => authController.login(req, res)),
);

authRouter.post(
  '/refresh',
  validate({ body: refreshSchema }),
  asyncHandler((req, res) => authController.refresh(req, res)),
);

authRouter.post(
  '/logout',
  authenticateJwt,
  validate({ body: logoutSchema }),
  asyncHandler((req, res) => authController.logout(req, res)),
);
