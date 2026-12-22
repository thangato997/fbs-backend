import { createFlightRouter } from './flight.routes.js';

export type { MvpFlightPricingConfig } from './flight-pricing.config.js';
export { createFlightRouter, type CreateFlightRouterOptions } from './flight.routes.js';
export const flightRouter = createFlightRouter();
