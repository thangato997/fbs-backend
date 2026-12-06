import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { loadOpenApiSpec } from '../../src/config/swagger.js';
import { AppError } from '../../src/modules/common/apiResponse.js';

describe('env config', () => {
  it('parses valid defaults', () => {
    const parsed = parseEnv({});
    expect(parsed.PORT).toBe(8080);
    expect(parsed.NODE_ENV).toBe('development');
  });

  it('throws on invalid PORT', () => {
    expect(() => parseEnv({ PORT: 'not-a-number' })).toThrow('Invalid environment configuration');
  });
});

describe('AppError', () => {
  it('stores statusCode, code, message, and details', () => {
    const err = new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'Bad input',
      details: [{ field: 'email', reason: 'Invalid email' }],
    });

    expect(err.statusCode).toBe(400);
    expect(err.code).toBe('VALIDATION_FAILED');
    expect(err.message).toBe('Bad input');
    expect(err.details).toEqual([{ field: 'email', reason: 'Invalid email' }]);
  });
});

describe('swagger loader', () => {
  it('returns null instead of crashing when openapi.yaml does not exist', () => {
    const spec = loadOpenApiSpec('/non-existent-path/openapi.yaml');
    expect(spec).toBeNull();
  });
});
