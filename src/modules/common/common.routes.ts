import { Router } from 'express';
import { asyncHandler, sendSuccess } from './apiResponse.js';

export const commonRouter = Router();

commonRouter.get(
  '/health',
  asyncHandler((req, res) => {
    sendSuccess(req, res, {
      status: 'ok',
      message: req.t('common.healthy'),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  }),
);
