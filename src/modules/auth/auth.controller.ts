import type { Request, Response } from 'express';
import { sendSuccess } from '../common/apiResponse.js';
import type { LoginInput, RefreshInput, RegisterInput } from './auth.schema.js';
import { authService } from './auth.service.js';

export class AuthController {
  async register(req: Request, res: Response): Promise<void> {
    const data = await authService.register(req.body as RegisterInput);
    sendSuccess(req, res, data, 201);
  }

  async login(req: Request, res: Response): Promise<void> {
    const data = await authService.login(req.body as LoginInput);
    sendSuccess(req, res, data, 200);
  }

  async refresh(req: Request, res: Response): Promise<void> {
    const data = await authService.refresh(req.body as RefreshInput);
    sendSuccess(req, res, data, 200);
  }
}

export const authController = new AuthController();
