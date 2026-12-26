import type { Request, Response } from 'express';
import { sendSuccess } from '../common/apiResponse.js';
import { resolveRequestLocale } from './flight-common.js';
import type { MvpFlightPricingConfig } from './flight-pricing.config.js';
import type { RepriceInput } from './flight-reprice.schema.js';
import { flightRepriceService } from './flight-reprice.service.js';

export class FlightRepriceController {
  private readonly pricingConfig: MvpFlightPricingConfig;

  constructor(pricingConfig: MvpFlightPricingConfig) {
    this.pricingConfig = pricingConfig;
  }

  async reprice(req: Request, res: Response): Promise<void> {
    const data = await flightRepriceService.reprice(req.body as RepriceInput, {
      locale: resolveRequestLocale(req),
      pricingConfig: this.pricingConfig,
    });
    sendSuccess(req, res, data, 200);
  }
}
