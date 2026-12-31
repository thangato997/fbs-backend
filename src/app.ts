import cors from 'cors';
import express, { type Express, Router } from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { i18nMiddleware } from './config/i18n.js';
import { createSwaggerRouter } from './config/swagger.js';
import { UserRole } from './database/models/User.model.js';
import { authenticateJwt, requireRoles } from './middlewares/auth.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { notFoundHandler } from './middlewares/notFound.js';
import { requestIdMiddleware } from './middlewares/requestId.js';
import { requestLoggerMiddleware } from './middlewares/requestLogger.js';
import { adminRouter } from './modules/admin/index.js';
import { authRouter } from './modules/auth/index.js';
import { createBookingRouter } from './modules/booking/index.js';
import { commonRouter } from './modules/common/common.routes.js';
import {
  airportRouter,
  createFlightRouter,
  type MvpFlightPricingConfig,
} from './modules/flight/index.js';
import { memberRouter } from './modules/member/index.js';
import {
  createPaymentWebhookRouter,
  createPublicPaymentRouter,
  PaymentService,
} from './modules/payment/index.js';

export interface CreateAppOptions {
  flightPricingConfig?: MvpFlightPricingConfig;
  paymentService?: PaymentService;
}

export function createApp(options?: CreateAppOptions): Express {
  const app = express();

  app.use(requestIdMiddleware);
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(
    cors({
      origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    }),
  );
  app.use(i18nMiddleware);
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(requestLoggerMiddleware);

  // Swagger UI (/api-docs and /swagger-ui.html redirect)
  app.use(createSwaggerRouter());

  // API v1 routes
  const apiV1 = Router();
  apiV1.use(commonRouter);
  apiV1.use('/auth', authRouter);
  apiV1.use(
    '/member',
    authenticateJwt,
    requireRoles(UserRole.MEMBER, UserRole.CS_STAFF, UserRole.OPS_ADMIN, UserRole.SUPER_ADMIN),
    memberRouter,
  );
  apiV1.use('/public/airports', airportRouter);
  apiV1.use('/public/flights', createFlightRouter({ pricingConfig: options?.flightPricingConfig }));
  apiV1.use(
    '/public/bookings',
    createBookingRouter({ pricingConfig: options?.flightPricingConfig }),
  );
  const paymentService = options?.paymentService ?? new PaymentService();
  apiV1.use('/public/payments', createPublicPaymentRouter({ paymentService }));
  apiV1.use('/webhooks/payments', createPaymentWebhookRouter({ paymentService }));
  apiV1.use('/admin', authenticateJwt, adminRouter);

  app.use('/api/v1', apiV1);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
