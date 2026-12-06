import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import yaml from 'yaml';
import { logger } from './logger.js';

export function resolveOpenApiPath(): string {
  return path.resolve(process.cwd(), 'docs', 'openapi.yaml');
}

export function loadOpenApiSpec(filePath = resolveOpenApiPath()): Record<string, unknown> | null {
  if (!fs.existsSync(filePath)) {
    logger.warn({ filePath }, 'OpenAPI spec file not found; Swagger UI will be disabled.');
    return null;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  return yaml.parse(raw) as Record<string, unknown>;
}

export function createSwaggerRouter(): Router {
  const router = Router();
  const spec = loadOpenApiSpec();

  router.get('/swagger-ui.html', (_req, res) => {
    res.redirect(302, '/api-docs');
  });

  if (spec) {
    router.use('/api-docs', swaggerUi.serve, swaggerUi.setup(spec));
  } else {
    router.get('/api-docs', (_req, res) => {
      res.status(503).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'OpenAPI specification is unavailable.',
        },
        meta: {
          timestamp: new Date().toISOString(),
          requestId: _req.requestId ?? 'unknown',
        },
      });
    });
  }

  return router;
}
