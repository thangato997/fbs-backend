import type { Request, Response } from 'express';
import { sendSuccess } from '../common/apiResponse.js';
import type { SearchAirportsQuery } from './airport.schema.js';
import { airportService } from './airport.service.js';

export class AirportController {
  async searchAirports(req: Request, res: Response): Promise<void> {
    const { q } = req.query as unknown as SearchAirportsQuery;
    const data = await airportService.searchAirports(q);
    sendSuccess(req, res, data, 200);
  }
}

export const airportController = new AirportController();
