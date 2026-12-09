import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const errorHandlerUrl = pathToFileURL(
  path.resolve(__dirname, '../src/middleware/errorHandler.js')
).href;
const appErrorUrl = pathToFileURL(path.resolve(__dirname, '../src/utils/AppError.js')).href;

test('errorHandler maps PostgreSQL, PostgREST, P0001 hints, and Auth errors safely without leaking internals in production', async () => {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { errorHandler } from '${errorHandlerUrl}';
      import { AppError } from '${appErrorUrl}';

      const invoke = (err) => {
        let statusCode = null;
        let body = null;
        const res = {
          status(code) { statusCode = code; return this; },
          json(payload) { body = payload; return this; },
        };
        errorHandler(err, { method: 'POST', originalUrl: '/api/test' }, res, () => {});
        return { statusCode, body };
      };

      const cases = [
        ['23505 unique', { code: '23505', detail: 'Key (slug)=(cafe) already exists' }, 409, 'DUPLICATE_RESOURCE'],
        ['23503 foreign key', { code: '23503', detail: 'Key (restaurant_id)=(x) missing' }, 400, 'FOREIGN_KEY_VIOLATION'],
        ['23514 check', { code: '23514', message: 'violates check constraint' }, 400, 'VALIDATION_ERROR'],
        ['22P02 invalid uuid', { code: '22P02', message: 'invalid input syntax for type uuid' }, 400, 'INVALID_IDENTIFIER'],
        ['42501 permission', { code: '42501', message: 'violates row-level security policy' }, 403, 'FORBIDDEN'],
        ['40P01 deadlock', { code: '40P01', message: 'deadlock detected' }, 409, 'CONCURRENT_MODIFICATION'],
        ['40001 serialization failure', { code: '40001', message: 'could not serialize access due to concurrent update' }, 409, 'CONCURRENT_MODIFICATION'],
        ['PGRST116 not found', { code: 'PGRST116', message: '0 rows' }, 404, 'RESOURCE_NOT_FOUND'],
        ['P0001 LAST_ACTIVE_OWNER_REQUIRED', { code: 'P0001', hint: 'LAST_ACTIVE_OWNER_REQUIRED' }, 409, 'LAST_ACTIVE_OWNER_REQUIRED'],
        ['P0001 ACTIVE_MEMBERSHIPS_EXIST', { code: 'P0001', hint: 'ACTIVE_MEMBERSHIPS_EXIST' }, 409, 'ACTIVE_MEMBERSHIPS_EXIST'],
        ['P0001 TARGET_PROFILE_INACTIVE', { code: 'P0001', hint: 'TARGET_PROFILE_INACTIVE' }, 409, 'TARGET_PROFILE_INACTIVE'],
        ['P0001 ACTIVE_OWNER_REQUIRED', { code: 'P0001', hint: 'ACTIVE_OWNER_REQUIRED' }, 409, 'ACTIVE_OWNER_REQUIRED'],
        ['P0001 RESTAURANT_NOT_FOUND', { code: 'P0001', hint: 'RESTAURANT_NOT_FOUND' }, 404, 'RESTAURANT_NOT_FOUND'],
        ['P0001 ACTIVE_MEMBERSHIP_NOT_FOUND', { code: 'P0001', hint: 'ACTIVE_MEMBERSHIP_NOT_FOUND' }, 404, 'ACTIVE_MEMBERSHIP_NOT_FOUND'],
        ['P0001 unknown fallback', { code: 'P0001', hint: 'UNKNOWN_RULE', message: 'SELECT * FROM secret Bearer eyJabc' }, 400, 'DATABASE_RULE_VIOLATION'],
        ['AuthApiError 401', { __isAuthError: true, name: 'AuthApiError', status: 401, message: 'Invalid JWT eyJhbGciOi' }, 401, 'AUTHENTICATION_FAILED'],
        ['AuthApiError 429', { __isAuthError: true, name: 'AuthApiError', status: 429 }, 429, 'AUTHENTICATION_FAILED'],
        ['Unknown DB error', Object.assign(new Error('SELECT * FROM auth.users Bearer eyJSECRET sb_secret_123'), { code: 'XX000', detail: 'internal sql detail' }), 500, 'INTERNAL_SERVER_ERROR'],
        ['Operational AppError', new AppError('Validation issue', 422, 'CUSTOM_ERR'), 422, 'CUSTOM_ERR'],
      ];

      for (const [label, err, expectedStatus, expectedCode] of cases) {
        const { statusCode, body } = invoke(err);
        assert.equal(statusCode, expectedStatus, label);
        assert.equal(body.success, false, label);
        assert.equal(body.error.code, expectedCode, label);
        assert.equal('stack' in body, false, label + ' must not include stack in production');
        const serialized = JSON.stringify(body);
        assert.equal(serialized.includes('SELECT *'), false, label + ' leaked SQL');
        assert.equal(serialized.includes('eyJ'), false, label + ' leaked JWT');
        assert.equal(serialized.includes('sb_secret_'), false, label + ' leaked secret');
        assert.equal(serialized.includes('internal sql detail'), false, label + ' leaked PG detail');
      }
      `,
    ],
    {
      cwd: os.tmpdir(),
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'production',
        SUPABASE_URL: '',
        SUPABASE_PUBLISHABLE_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d.toString()));
  const exitCode = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(exitCode, 0, stderr);
});
