import type { Request, Response } from 'express';
import { sendSuccess } from '../common/apiResponse.js';
import { resolveRequestLocale } from './flight-common.js';
import { getFlightFareRules } from './flight-fare-rules.service.js';

export async function flightFareRulesController(req: Request, res: Response): Promise<void> {
  const data = await getFlightFareRules(
    Number(req.params.flightId),
    Number(req.query.fareClassId),
    resolveRequestLocale(req),
  );
  sendSuccess(req, res, data, 200);
}
