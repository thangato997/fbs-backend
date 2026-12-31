import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler } from '../common/apiResponse.js';
import { PaymentController } from './payment.controller.js';
import { gatewayParamSchema, initiatePaymentSchema } from './payment.schema.js';
import { PaymentService } from './payment.service.js';

export interface CreatePaymentRouterOptions {
  paymentService?: PaymentService;
}

export function createPublicPaymentRouter(options?: CreatePaymentRouterOptions): Router {
  const router = Router();
  const controller = new PaymentController(options?.paymentService ?? new PaymentService());

  router.post(
    '/initiate',
    validate({ body: initiatePaymentSchema }),
    asyncHandler((req, res) => controller.initiatePayment(req, res)),
  );

  return router;
}

export function createPaymentWebhookRouter(options?: CreatePaymentRouterOptions): Router {
  const router = Router();
  const controller = new PaymentController(options?.paymentService ?? new PaymentService());

  // Standard VNPay Sandbox v2.1.0 IPN callback uses GET query parameters.
  router.get(
    '/vnpay',
    asyncHandler((req, res) => controller.handleVnpayIpnGet(req, res)),
  );
  // OpenAPI contract: POST /webhooks/payments/{gateway}.
  router.post(
    '/:gateway',
    validate({ params: gatewayParamSchema }),
    asyncHandler((req, res) => controller.handlePaymentWebhook(req, res)),
  );

  return router;
}

export const publicPaymentRouter = createPublicPaymentRouter();
export const paymentWebhookRouter = createPaymentWebhookRouter();

export { PaymentController } from './payment.controller.js';
export {
  PaymentService,
  type InitiatePaymentDataDto,
  type PaymentServiceOptions,
  type VnpayConfig,
} from './payment.service.js';
