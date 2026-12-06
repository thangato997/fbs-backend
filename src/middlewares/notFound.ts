import type { Request, Response } from 'express';
import { AppError } from '../modules/common/apiResponse.js';

export function notFoundHandler(_req: Request, _res: Response): void {
  throw new AppError({
    statusCode: 404,
    code: 'NOT_FOUND',
  });
}
