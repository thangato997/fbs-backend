import fs from 'node:fs';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { i18nMiddleware } from '../../src/config/i18n.js';
import { resolveOpenApiPath } from '../../src/config/swagger.js';
import { errorHandler } from '../../src/middlewares/errorHandler.js';
import { requestIdMiddleware } from '../../src/middlewares/requestId.js';
import { validate } from '../../src/middlewares/validate.js';
import { AppError, asyncHandler, sendSuccess } from '../../src/modules/common/apiResponse.js';

describe('Express app skeleton (BE-01)', () => {
  const app = createApp();

  it('GET /api/v1/health returns Vietnamese message by default', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.message).toBe('Hệ thống đang hoạt động bình thường.');
    expect(res.body.meta.requestId).toBe(res.headers['x-request-id']);
    expect(res.body.meta.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('GET /api/v1/health returns English message when Accept-Language: en', async () => {
    const res = await request(app).get('/api/v1/health').set('Accept-Language', 'en');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.message).toBe('Service is healthy.');
  });

  it('returns 404 ApiErrorResponse for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist').set('Accept-Language', 'en');

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.message).toBe('Requested resource was not found.');
    expect(res.body.meta.requestId).toBeTruthy();
  });

  it('returns 400 ApiErrorResponse for malformed JSON body', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .set('Accept-Language', 'en')
      .send('{"brokenJson": ');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.message).toBe('Malformed JSON request body.');
  });

  it('GET /swagger-ui.html redirects to /api-docs', async () => {
    const res = await request(app).get('/swagger-ui.html');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/api-docs');
  });

  it('GET /api-docs/ serves Swagger UI when docs/openapi.yaml exists', async () => {
    if (!fs.existsSync(resolveOpenApiPath())) {
      return;
    }

    const res = await request(app).get('/api-docs/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Swagger UI');
  });
});

describe('errorHandler & validate middleware i18n', () => {
  function createTestHarness() {
    const testApp = express();
    testApp.use(requestIdMiddleware);
    testApp.use(express.json());
    testApp.use(i18nMiddleware);

    const bodySchema = z.object({
      email: z.string().email(),
      passengersCount: z.number().int().min(1),
    });

    testApp.post(
      '/test/validate',
      validate({ body: bodySchema }),
      asyncHandler((req, res) => {
        sendSuccess(req, res, { ok: true });
      }),
    );

    testApp.get(
      '/test/app-error',
      asyncHandler(() => {
        throw new AppError({
          statusCode: 404,
          code: 'BOOKING_NOT_FOUND',
        });
      }),
    );

    testApp.get(
      '/test/unexpected-error',
      asyncHandler(() => {
        throw new Error('Sensitive DB password leaked');
      }),
    );

    testApp.use(errorHandler);
    return testApp;
  }

  const testApp = createTestHarness();

  it('maps ZodError to 400 ApiErrorResponse with English message when Accept-Language: en', async () => {
    const res = await request(testApp)
      .post('/test/validate')
      .set('Accept-Language', 'en')
      .set('X-Request-Id', 'req_custom_123')
      .send({ email: 'not-an-email', passengersCount: 0 });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Input validation failed.',
      },
      meta: {
        requestId: 'req_custom_123',
      },
    });
    expect(res.body.error.details).toHaveLength(2);
    expect(res.body.error.details[0]).toHaveProperty('field', 'email');
  });

  it('maps ZodError to 400 ApiErrorResponse with Vietnamese message by default', async () => {
    const res = await request(testApp)
      .post('/test/validate')
      .send({ email: 'bad', passengersCount: 1 });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.message).toBe('Dữ liệu đầu vào không hợp lệ.');
  });

  it('maps AppError to localized ApiErrorResponse', async () => {
    const res = await request(testApp).get('/test/app-error').set('Accept-Language', 'en');

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('BOOKING_NOT_FOUND');
    expect(res.body.error.message).toBe('Booking not found or lookup details do not match.');
  });

  it('masks unexpected errors as 500 INTERNAL_SERVER_ERROR', async () => {
    const res = await request(testApp).get('/test/unexpected-error').set('Accept-Language', 'en');

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(res.body.error.message).not.toContain('Sensitive DB password');
  });
});
