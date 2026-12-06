import type { TFunction } from 'i18next';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      t: TFunction;
      language: string;
    }
  }
}

export {};
