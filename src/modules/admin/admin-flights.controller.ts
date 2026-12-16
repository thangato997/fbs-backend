import type { Request, Response } from 'express';
import { type ZodError } from 'zod';
import { AppError, sendSuccess } from '../common/apiResponse.js';
import {
  createFlightScheduleSchema,
  flightIdParamSchema,
  listAdminFlightsQuerySchema,
  listAircraftsQuerySchema,
  listAirlinesQuerySchema,
  updateFlightStatusSchema,
} from './admin-flights.schema.js';
import { adminFlightsService } from './admin-flights.service.js';

function throwValidationError(error: ZodError): never {
  throw new AppError({
    statusCode: 400,
    code: 'VALIDATION_FAILED',
    message: 'Dữ liệu đầu vào không hợp lệ.',
    details: error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.message,
    })),
  });
}

export async function listAdminAirlinesController(req: Request, res: Response): Promise<void> {
  const parsed = listAirlinesQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throwValidationError(parsed.error);
  }

  const data = await adminFlightsService.listAirlines(parsed.data);
  sendSuccess(req, res, data, 200);
}

export async function listAdminAircraftsController(req: Request, res: Response): Promise<void> {
  const parsed = listAircraftsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throwValidationError(parsed.error);
  }

  const data = await adminFlightsService.listAircrafts(parsed.data);
  sendSuccess(req, res, data, 200);
}

export async function listAdminFlightsController(req: Request, res: Response): Promise<void> {
  const parsed = listAdminFlightsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throwValidationError(parsed.error);
  }

  const data = await adminFlightsService.listFlights(parsed.data);
  sendSuccess(req, res, data, 200);
}

export async function createAdminFlightScheduleController(
  req: Request,
  res: Response,
): Promise<void> {
  const parsed = createFlightScheduleSchema.safeParse(req.body);
  if (!parsed.success) {
    throwValidationError(parsed.error);
  }

  const actorUserId = req.user?.id ?? 0;
  const data = await adminFlightsService.createFlightSchedule(parsed.data, {
    userId: actorUserId,
    ipAddress: req.ip ?? null,
  });

  sendSuccess(req, res, data, 201);
}

export async function updateAdminFlightStatusController(
  req: Request,
  res: Response,
): Promise<void> {
  const paramParsed = flightIdParamSchema.safeParse(req.params);
  if (!paramParsed.success) {
    throwValidationError(paramParsed.error);
  }

  const bodyParsed = updateFlightStatusSchema.safeParse(req.body);
  if (!bodyParsed.success) {
    throwValidationError(bodyParsed.error);
  }

  const actorUserId = req.user?.id ?? 0;
  const data = await adminFlightsService.updateFlightStatus(paramParsed.data.id, bodyParsed.data, {
    userId: actorUserId,
    ipAddress: req.ip ?? null,
  });

  sendSuccess(req, res, data, 200);
}
