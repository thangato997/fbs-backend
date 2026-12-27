import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import {
  createValidatedMvpPricingConfig,
  getDefaultMvpPricingConfig,
  type MvpFlightPricingConfig,
} from './flight-pricing.config.js';
import { flightFareRulesController } from './flight-fare-rules.controller.js';
import { fareRulesParamsSchema, fareRulesQuerySchema } from './flight-fare-rules.schema.js';
import { FlightRepriceController } from './flight-reprice.controller.js';
import { flightRepriceSchema } from './flight-reprice.schema.js';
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

  const repriceController = new FlightRepriceController(pricingConfig);
  router.post(
    '/reprice',
    validate({ body: flightRepriceSchema }),
    asyncHandler((req, res) => repriceController.reprice(req, res)),
  );

  router.get(
    '/:flightId?/fare-rules',
    validate({ params: fareRulesParamsSchema, query: fareRulesQuerySchema }),
    asyncHandler(flightFareRulesController),
  );

  return router;
}
