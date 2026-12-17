import type { Request, Response } from 'express';
import { AppError, sendSuccess } from '../common/apiResponse.js';
import type { MemberBookingsQuery } from './member.schema.js';
import { memberService, type MemberLanguage } from './member.service.js';

function requireUserId(req: Request): number {
  if (!req.user) {
    throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
  }
  return req.user.id;
}

function requestLanguage(req: Request): MemberLanguage {
  return req.language?.toLowerCase().startsWith('en') ? 'en' : 'vi';
}

export class MemberController {
  async getProfile(req: Request, res: Response): Promise<void> {
    const data = await memberService.getProfile(requireUserId(req));
    sendSuccess(req, res, data, 200);
  }

  async updateProfile(req: Request, res: Response): Promise<void> {
    const data = await memberService.updateProfile(
      requireUserId(req),
      req.body as Parameters<typeof memberService.updateProfile>[1],
    );
    sendSuccess(req, res, data, 200);
  }

  async listSavedPassengers(req: Request, res: Response): Promise<void> {
    const data = await memberService.listSavedPassengers(requireUserId(req));
    sendSuccess(req, res, data, 200);
  }

  async createSavedPassenger(req: Request, res: Response): Promise<void> {
    const data = await memberService.createSavedPassenger(
      requireUserId(req),
      req.body as Parameters<typeof memberService.createSavedPassenger>[1],
    );
    sendSuccess(req, res, data, 201);
  }

  async deleteSavedPassenger(req: Request, res: Response): Promise<void> {
    const data = await memberService.deleteSavedPassenger(
      requireUserId(req),
      Number(req.params.id),
    );
    sendSuccess(req, res, data, 200);
  }

  async listBookings(req: Request, res: Response): Promise<void> {
    const data = await memberService.listBookings(
      requireUserId(req),
      req.query as unknown as MemberBookingsQuery,
      requestLanguage(req),
    );
    sendSuccess(req, res, data, 200);
  }
}

export const memberController = new MemberController();
