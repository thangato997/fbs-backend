import type { TFunction } from 'i18next';
import type { UserRole } from '../database/models/User.model.js';

export interface AuthenticatedUser {
  id: number;
  email: string;
  role: UserRole;
}

export interface AuthenticatedAccessToken {
  token: string;
  expiresAt?: number;
}

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      t: TFunction;
      language: string;
      user?: AuthenticatedUser;
      accessToken?: AuthenticatedAccessToken;
    }
  }
}

export {};
