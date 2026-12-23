import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import {
  createValidatedMvpPricingConfig,
  getDefaultMvpPricingConfig,
  type MvpFlightPricingConfig,
} from './flight-pricing.config.js';
import { FlightSearchController } from './flight-search.controller.js';
import { flightSearchSchema } from './flight-search.schema.js';

export interface CreateFlightRouterOptions {
  pricingConfig?: MvpFlightPricingConfig;
}

export function createFlightRouter(options?: CreateFlightRouterOptions): Router {
  const router = Router();
  const pricingConfig = options?.pricingConfig
    ? createValidatedMvpPricingConfig(options.pricingConfig)
    : getDefaultMvpPricingConfig();

  const searchController = new FlightSearchController(pricingConfig);
  router.post(
    '/search',
    validate({ body: flightSearchSchema }),
    asyncHandler((req, res) => searchController.searchFlights(req, res)),
  );

  return router;
}
