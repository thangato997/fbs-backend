import type { Request, Response } from 'express';
import { sendSuccess } from '../common/apiResponse.js';
import type { MvpFlightPricingConfig } from './flight-pricing.config.js';
import type { FlightSearchInput } from './flight-search.schema.js';
import { flightSearchService } from './flight-search.service.js';
import type { SupportedLocale } from './flight-search.timezone.js';

function resolveRequestLocale(req: Request): SupportedLocale {
  return req.language?.toLowerCase().startsWith('en') ? 'en' : 'vi';
}

export class FlightSearchController {
  private readonly pricingConfig: MvpFlightPricingConfig;

  constructor(pricingConfig: MvpFlightPricingConfig) {
    this.pricingConfig = pricingConfig;
  }

  async searchFlights(req: Request, res: Response): Promise<void> {
    const data = await flightSearchService.searchFlights(req.body as FlightSearchInput, {
      locale: resolveRequestLocale(req),
      pricingConfig: this.pricingConfig,
    });
    sendSuccess(req, res, data, 200);
  }
}
