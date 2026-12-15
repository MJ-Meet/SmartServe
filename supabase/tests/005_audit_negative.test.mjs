import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_SQL_PATH = path.resolve(__dirname, '../verification/005_post_migration_audit.sql');

const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const FORBIDDEN_HOST_TOKENS = ['.supabase.co', '.supabase.com', 'amwjxkvvnraoynzkyfta'];

if (!LOCAL_DB_URL) {
  throw new Error('LOCAL_DATABASE_URL is required (must point to local PostgreSQL 17 only).');
}

const parsed = new URL(LOCAL_DB_URL);
if (
  !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase()) ||
  FORBIDDEN_HOST_TOKENS.some((tok) => LOCAL_DB_URL.toLowerCase().includes(tok))
) {
  throw new Error(`REFUSED: LOCAL_DATABASE_URL must target loopback only. Got ${parsed.hostname}`);
}

const runAuditInRolledBackTx = async (setupSql = '') => {
  const auditSql = await fs.readFile(AUDIT_SQL_PATH, 'utf8');
  const script = [
    'BEGIN;',
    setupSql,
    auditSql,
    'ROLLBACK;',
  ].join('\n');

  const stdout = await new Promise((resolve, reject) => {
    const child = spawn('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '--csv'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('psql audit timed out'));
    }, 30000);
    child.stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { err += chunk.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`psql exited ${code}: ${err}`));
      else resolve(out);
    });
    child.stdin.write(script);
    child.stdin.end();
  });

  const lines = stdout.split(/\r?\n/).filter(Boolean);
  return lines;
};

test('A0: Healthy M001-M005 baseline passes 005_post_migration_audit.sql with 0 FAIL rows and checks all 55 functions', async () => {
  const lines = await runAuditInRolledBackTx();
  const fnRows = lines.filter((l) => l.startsWith('fn_'));
  assert.equal(fnRows.length, 55, `Expected 55 cumulative function audit rows, got ${fnRows.length}`);

  const failLines = lines.filter((l) => /,FAIL(?:,|$)/.test(l));
  assert.deepEqual(failLines, [], `Expected zero FAIL rows on clean M005 schema, got: ${failLines.join(' | ')}`);
});

test('A1: Deliberately missing expected function fails 005_post_migration_audit.sql with explicit check name', async () => {
  const lines = await runAuditInRolledBackTx(
    'DROP FUNCTION public.get_currency_decimal_scale(text);'
  );
  const missingFail = lines.find(
    (l) => l.includes('fn_get_currency_decimal_scale') && l.includes(',FAIL,')
  );
  assert.ok(
    missingFail,
    `Expected fn_get_currency_decimal_scale to FAIL when dropped. Output sample: ${lines.filter((l) => l.includes('FAIL')).join(' | ')}`
  );
});

test('A2: Unexpected function in public schema fails zero_unexpected_public_functions with exact signature', async () => {
  const lines = await runAuditInRolledBackTx(`
    CREATE FUNCTION public.stray_audit_backdoor(p_id uuid)
    RETURNS void
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = ''
    AS $$ SELECT NULL::void; $$;
  `);
  const strayFail = lines.find(
    (l) =>
      l.startsWith('zero_unexpected_public_functions,FAIL,') &&
      l.includes('public.stray_audit_backdoor(p_id uuid)')
  );
  assert.ok(
    strayFail,
    `Expected zero_unexpected_public_functions FAIL naming public.stray_audit_backdoor(p_id uuid). Lines: ${lines.filter((l) => l.includes('unexpected')).join(' | ')}`
  );
});

test('A3: Unexpected custom function in non-public exposed/custom schema fails zero_unexpected_exposed_schema_functions', async () => {
  const lines = await runAuditInRolledBackTx(`
    CREATE SCHEMA stray_exposed_api;
    CREATE FUNCTION stray_exposed_api.stray_exposed_rpc()
    RETURNS text
    LANGUAGE sql
    AS $$ SELECT 'oops'::text; $$;
  `);
  const exposedFail = lines.find(
    (l) =>
      l.startsWith('zero_unexpected_exposed_schema_functions,FAIL,') &&
      l.includes('stray_exposed_api.stray_exposed_rpc()')
  );
  assert.ok(
    exposedFail,
    `Expected zero_unexpected_exposed_schema_functions FAIL naming stray_exposed_api.stray_exposed_rpc(). Lines: ${lines.filter((l) => l.includes('unexpected')).join(' | ')}`
  );
});
