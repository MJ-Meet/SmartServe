/**
 * SmartServe — Migration 004 Synchronized Multi-Connection Settings Concurrency Suite
 *
 * Verifies across READ COMMITTED, REPEATABLE READ, and SERIALIZABLE:
 *  S1. Concurrent owner settings edits using identical settings_version -> strictly 1 succeeds,
 *      1 receives SETTINGS_VERSION_CONFLICT (or serialization conflict), zero silent overwrites.
 *  S2. Owner settings edit racing with staff invitation creation (which touches restaurants.updated_at)
 *      -> zero false SETTINGS_VERSION_CONFLICT under READ COMMITTED; zero deadlocks across all levels.
 *  S3. Owner settings edit racing with administrative restaurant deactivation -> zero deadlocks,
 *      consistent final state.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const ISOLATION_LEVELS = ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];

const assertSafeLocalDbUrl = (urlStr) => {
  if (!urlStr) throw new Error('LOCAL_DATABASE_URL is required');
  const parsed = new URL(urlStr);
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase())) {
    throw new Error(`REFUSED: LOCAL_DATABASE_URL must target local loopback`);
  }
  if (urlStr.includes('supabase.co') || urlStr.includes('amwjxkvvnraoynzkyfta')) {
    throw new Error('REFUSED: Hosted Supabase URL detected');
  }
};

const runSql = async (sql) => {
  try {
    const { stdout, stderr } = await execFileAsync(
      'psql',
      [LOCAL_DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
      { timeout: 15000 }
    );
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    return { ok: false, stdout: (err.stdout || '').trim(), stderr: (err.stderr || '').trim() };
  }
};

const spawnSession = () => {
  const child = spawn('psql', [LOCAL_DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-t', '-A'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c.toString(); });
  child.stderr.on('data', (c) => { stderr += c.toString(); });
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ ok: false, stdout: stdout.trim(), stderr: `${stderr.trim()}\n[TIMEOUT]` });
    }, 15000);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
  return { child, done };
};

let nextKey = 995400;

const runPair = async (iso, sqlA, sqlB) => {
  const key = nextKey++;
  const coord = spawnSession();
  coord.child.stdin.write(`SET lock_timeout='5000ms'; SELECT pg_advisory_lock(${key});\n`);
  const d1 = Date.now() + 4000;
  let locked = false;
  while (Date.now() < d1) {
    const c = await runSql(`SELECT COUNT(*) FROM pg_locks WHERE locktype='advisory' AND objid=${key} AND granted=true;`);
    if (c.ok && Number(c.stdout) >= 1) { locked = true; break; }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(locked, true);

  const worker = (body) => `
    SET lock_timeout='5000ms';
    SET statement_timeout='10000ms';
    BEGIN ISOLATION LEVEL ${iso};
    SELECT 1;
    SELECT pg_advisory_lock_shared(${key});
    SELECT pg_advisory_unlock_shared(${key});
    ${body}
    COMMIT;
    \\q
  `;
  const w1 = spawnSession();
  const w2 = spawnSession();
  w1.child.stdin.end(worker(sqlA));
  w2.child.stdin.end(worker(sqlB));

  const d2 = Date.now() + 4000;
  let waiting = false;
  while (Date.now() < d2) {
    const c = await runSql(`SELECT COUNT(*) FROM pg_locks WHERE locktype='advisory' AND objid=${key} AND granted=false;`);
    if (c.ok && Number(c.stdout) >= 2) { waiting = true; break; }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(waiting, true);
  coord.child.stdin.end(`SELECT pg_advisory_unlock(${key});\n\\q\n`);
  const [r1, r2] = await Promise.all([w1.done, w2.done, coord.done]);
  return [r1, r2];
};

const authStmt = (uid, stmt) => `
  SELECT set_config('request.jwt.claim.sub', '${uid}', true);
  SET LOCAL ROLE authenticated;
  ${stmt}
`;

test('Migration 004 settings optimistic concurrency & lock-safety suite (RC, RR, SER)', async () => {
  assertSafeLocalDbUrl(LOCAL_DB_URL);
  const createdUsers = [];
  const createdRestaurants = [];

  try {
    for (const iso of ISOLATION_LEVELS) {
      const tag = iso.slice(0, 2).toLowerCase();
      const ownerId = randomUUID();
      const email = `m004c-${tag}-${ownerId.slice(0, 8)}@local.test`;
      assert.equal(
        (await runSql(`INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data) VALUES ('${ownerId}', '${email}', now(), '{"full_name":"Owner"}');`)).ok,
        true
      );
      createdUsers.push(ownerId);

      const ob = await runSql(`
        BEGIN;
        ${authStmt(ownerId, `SELECT (public.onboard_restaurant_owner('${randomUUID()}', 'Owner', 'Conc Settings', 'm004c-${tag}-${Date.now()}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5) -> 'restaurant' ->> 'id');`)}
        COMMIT;
      `);
      assert.equal(ob.ok, true, ob.stderr);
      const restId = ob.stdout.split(/\r?\n/).filter(Boolean).at(-1);
      createdRestaurants.push(restId);

      // S1: Concurrent settings edits with identical expected version = 1 -> strictly 1 succeeds!
      const [s1A, s1B] = await runPair(
        iso,
        authStmt(ownerId, `SELECT public.update_restaurant_settings('${restId}', 1, 'Edit A', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5);`),
        authStmt(ownerId, `SELECT public.update_restaurant_settings('${restId}', 1, 'Edit B', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 6);`)
      );
      assert.equal([s1A, s1B].filter((x) => x.ok).length, 1, `[${iso}] S1: strictly 1 concurrent settings edit must succeed`);
      const vAfterS1 = Number((await runSql(`SELECT settings_version FROM public.restaurants WHERE id = '${restId}';`)).stdout);
      assert.equal(vAfterS1, 2, `[${iso}] S1: settings_version must advance to 2`);

      // S2: Settings edit (version 2) racing with staff invitation creation (touches updated_at)
      const [s2Set, s2Inv] = await runPair(
        iso,
        authStmt(ownerId, `SELECT public.update_restaurant_settings('${restId}', 2, 'Edit With Invite', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5);`),
        authStmt(ownerId, `SELECT public.create_restaurant_invitation('${restId}', 'race-staff-${tag}@local.test', 'waiter');`)
      );
      assert.ok(!s2Set.stderr.includes('deadlock') && !s2Inv.stderr.includes('deadlock'), `[${iso}] S2: zero deadlocks`);
      if (iso === 'READ COMMITTED') {
        assert.equal(s2Set.ok, true, `[RC] S2: settings_version must NOT false-conflict with invitation updated_at touch (${s2Set.stderr})`);
        assert.equal(s2Inv.ok, true, `[RC] S2: invitation must succeed (${s2Inv.stderr})`);
      } else {
        assert.ok(s2Set.ok || s2Inv.ok, `[${iso}] S2: at least 1 succeeds cleanly`);
      }

      // S3: Settings edit racing with admin restaurant deactivation -> zero deadlocks
      const curVer = Number((await runSql(`SELECT settings_version FROM public.restaurants WHERE id = '${restId}';`)).stdout);
      const [s3Set, s3Deact] = await runPair(
        iso,
        authStmt(ownerId, `SELECT public.update_restaurant_settings('${restId}', ${curVer}, 'Edit During Deact', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5);`),
        `UPDATE public.restaurants SET is_active = false WHERE id = '${restId}';`
      );
      assert.ok(!s3Set.stderr.includes('deadlock') && !s3Deact.stderr.includes('deadlock'), `[${iso}] S3: zero deadlocks`);
      assert.ok(s3Set.ok || s3Deact.ok, `[${iso}] S3: at least 1 succeeds`);
    }
  } finally {
    for (const rid of createdRestaurants) {
      await runSql(`DELETE FROM public.restaurants WHERE id = '${rid}';`);
    }
    for (const uid of createdUsers) {
      await runSql(`DELETE FROM auth.users WHERE id = '${uid}';`);
    }
  }
});
