import { Router } from 'express';
import { optionalAuthenticateJwt } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import {
  createValidatedMvpPricingConfig,
  getDefaultMvpPricingConfig,
  type MvpFlightPricingConfig,
} from '../flight/flight-pricing.config.js';
import { BookingController } from './booking.controller.js';
import { createBookingSchema } from './booking.schema.js';
import { BookingService } from './booking.service.js';

export interface CreateBookingRouterOptions {
  pricingConfig?: MvpFlightPricingConfig;
}

export function createBookingRouter(options?: CreateBookingRouterOptions): Router {
  const router = Router();
  const pricingConfig = options?.pricingConfig
    ? createValidatedMvpPricingConfig(options.pricingConfig)
    : getDefaultMvpPricingConfig();

  const controller = new BookingController(new BookingService(pricingConfig));
  router.post(
    '/',
    optionalAuthenticateJwt,
    validate({ body: createBookingSchema }),
    asyncHandler((req, res) => controller.createBooking(req, res)),
  );

  return router;
}
