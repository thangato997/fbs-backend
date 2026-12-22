import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import {
  createValidatedMvpPricingConfig,
  loadMvpPricingConfigFromEnv,
  type MvpFlightPricingConfig,
} from './flight-pricing.config.js';
import { FlightSearchController } from './flight-search.controller.js';
import { flightSearchSchema } from './flight-search.schema.js';

export interface CreateFlightRouterOptions {
  pricingConfig?: MvpFlightPricingConfig;
}

function resolveStartupPricingConfig(
  options?: CreateFlightRouterOptions,
): MvpFlightPricingConfig | null {
  if (options?.pricingConfig) {
    return createValidatedMvpPricingConfig(options.pricingConfig);
  }
  if (process.env.FLIGHT_MVP_SERVICE_FEE_VND !== undefined) {
    return loadMvpPricingConfigFromEnv(process.env);
  }
  return null;
}

export function createFlightRouter(options?: CreateFlightRouterOptions): Router {
  const router = Router();
  const pricingConfig = resolveStartupPricingConfig(options);

  if (pricingConfig) {
    const searchController = new FlightSearchController(pricingConfig);
    router.post(
      '/search',
      validate({ body: flightSearchSchema }),
      asyncHandler((req, res) => searchController.searchFlights(req, res)),
    );
  }

  return router;
}
