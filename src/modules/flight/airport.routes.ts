import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import { airportController } from './airport.controller.js';
import { searchAirportsQuerySchema } from './airport.schema.js';

export const airportRouter = Router();

airportRouter.get(
  '/',
  validate({ query: searchAirportsQuerySchema }),
  asyncHandler((req, res) => airportController.searchAirports(req, res)),
);
