/**
 * SmartServe — Migration 002 Positively Synchronized Multi-Connection Concurrency Suite
 *
 * DO NOT EXECUTE AGAINST HOSTED SUPABASE PROJECTS.
 *
 * Uses a real PostgreSQL coordinator-worker barrier (`pg_locks` readiness check:
 * coordinator confirms its exclusive advisory lock is granted AND BOTH worker
 * sessions are visibly waiting on `pg_advisory_lock_shared(barrierKey)` after
 * establishing their transaction snapshot `SELECT 1` before releasing the barrier).
 * Zero fixed-sleep race assumptions; bounded `lock_timeout`, `statement_timeout`,
 * and child-process timeouts prevent hangs.
 *
 * Scenarios verified across READ COMMITTED, REPEATABLE READ, and SERIALIZABLE:
 *   MC1. Concurrent first-time onboarding (RC, RR, SER)
 *   MC2. Lifetime quota boundary 2/3 -> max 1 succeeds (RC, RR, SER)
 *   MC3. Rolling 24h quota boundary 1/2 -> max 1 succeeds (RC, RR, SER)
 *   MC4. Concurrent identical idempotency keys -> creates AT MOST ONE restaurant (RC, RR, SER)
 *   MC5. Concurrent conflicting idempotency keys -> 1 succeeds, 1 conflict/40001 (RC, RR)
 *   MC6. Profile deactivation vs onboarding -> 0 active memberships on deactivated profile (RC, RR, SER)
 *   MC7. Membership revocation (leave_restaurant) vs replay -> 0 unauthorized disclosure (RC, RR, SER)
 *   MC8. Restaurant deletion vs replay -> clean serialization, 0 deleted-venue disclosure (RC, RR, SER)
 *   MC9. Committed onboarding + simulated lost response & safe idempotent retry
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const ISOLATION_LEVELS = ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];
const LOCK_TIMEOUT_MS = 5000;
const STATEMENT_TIMEOUT_MS = 10000;
const PROCESS_TIMEOUT_MS = 15000;

const assertSafeLocalDbUrl = (urlStr) => {
  if (!urlStr) throw new Error('LOCAL_DATABASE_URL is required');
  const parsed = new URL(urlStr);
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase())) {
    throw new Error(`REFUSED: LOCAL_DATABASE_URL must target localhost/127.0.0.1, got ${parsed.hostname}`);
  }
  if (urlStr.includes('supabase.co') || urlStr.includes('amwjxkvvnraoynzkyfta')) {
    throw new Error('REFUSED: Hosted Supabase URL detected');
  }
};

const runSql = async (sql, { timeoutMs = PROCESS_TIMEOUT_MS } = {}) => {
  try {
    const { stdout, stderr } = await execFileAsync(
      'psql',
      [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
      { timeout: timeoutMs }
    );
    return { ok: true, code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    return {
      ok: false,
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: (err.stdout || '').trim(),
      stderr: (err.stderr || '').trim(),
      message: err.message,
    };
  }
};

const spawnPsqlInteractive = () => {
  const child = spawn('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  const done = new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ ok: false, code: -1, stdout: stdout.trim(), stderr: `${stderr.trim()}\n[TIMEOUT]` });
    }, PROCESS_TIMEOUT_MS);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });

  return { child, done };
};

/**
 * Positively synchronized two-connection barrier:
 *  1. Coordinator acquires `pg_advisory_lock(barrierKey)` and waits until `pg_locks`
 *     confirms `granted = true`.
 *  2. Worker 1 and Worker 2 both open `BEGIN ISOLATION LEVEL <iso>`, establish their
 *     snapshot (`SELECT 1`), and block on `pg_advisory_lock_shared(barrierKey)`.
 *  3. Coordinator polls `pg_locks` until BOTH workers (`COUNT(*) = 2` with `granted = false`)
 *     are positively confirmed waiting at the barrier before releasing the lock.
 */
let nextBarrierKey = 884200;

const runSynchronizedPair = async (isoLevel, sqlA, sqlB) => {
  const barrierKey = nextBarrierKey++;
  const coord = spawnPsqlInteractive();

  coord.child.stdin.write(`
    SET lock_timeout = '${LOCK_TIMEOUT_MS}ms';
    SET statement_timeout = '${STATEMENT_TIMEOUT_MS}ms';
    SELECT pg_advisory_lock(${barrierKey});
  `);

  const acquireDeadline = Date.now() + 4000;
  let acquired = false;
  while (Date.now() < acquireDeadline) {
    const chk = await runSql(`
      SELECT COUNT(*) FROM pg_locks
      WHERE locktype = 'advisory' AND objid = ${barrierKey} AND granted = true;
    `);
    if (chk.ok && Number(chk.stdout) >= 1) {
      acquired = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(acquired, true, `Coordinator failed to acquire barrier lock ${barrierKey}`);

  const buildWorker = (body) => `
    SET lock_timeout = '${LOCK_TIMEOUT_MS}ms';
    SET statement_timeout = '${STATEMENT_TIMEOUT_MS}ms';
    BEGIN ISOLATION LEVEL ${isoLevel};
    SELECT 1;
    SELECT pg_advisory_xact_lock_shared(${barrierKey});
    ${body}
    COMMIT;
  `;

  const w1 = spawnPsqlInteractive();
  const w2 = spawnPsqlInteractive();
  w1.child.stdin.end(buildWorker(sqlA));
  w2.child.stdin.end(buildWorker(sqlB));

  // Positively wait until BOTH workers are blocked on the barrier lock
  const readyDeadline = Date.now() + 5000;
  let bothReady = false;
  while (Date.now() < readyDeadline) {
    const chk = await runSql(`
      SELECT COUNT(*) FROM pg_locks
      WHERE locktype = 'advisory' AND objid = ${barrierKey} AND granted = false;
    `);
    if (chk.ok && Number(chk.stdout) >= 2) {
      bothReady = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  // Release both workers simultaneously
  coord.child.stdin.end(`SELECT pg_advisory_unlock(${barrierKey});\n`);
  const [resA, resB] = await Promise.all([w1.done, w2.done, coord.done]);
  assert.equal(bothReady, true, `Workers did not both reach barrier ${barrierKey} in time`);
  return [resA, resB];
};

const extractJsonPayload = (stdout) => {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith('{') && l.endsWith('}'));
  assert.ok(line, `Expected JSON line in psql output, got: ${stdout}`);
  return JSON.parse(line);
};

const authAs = (userId) =>
  `SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', true);`;

const createdUserIds = [];

const createTempAuthUser = async (label) => {
  const uid = randomUUID();
  createdUserIds.push(uid);
  const res = await runSql(`
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) VALUES (
      '${uid}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'mc2.${label}.${uid.slice(0, 8)}@local.test', 'x', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
    );
  `);
  assert.equal(res.ok, true, `Failed to seed user ${label}: ${res.stderr}`);
  return uid;
};

const cleanupAll = async () => {
  await runSql(`DELETE FROM public.restaurants WHERE slug LIKE 'mc2-%';`);
  if (createdUserIds.length > 0) {
    const idList = createdUserIds.map((id) => `'${id}'`).join(',');
    await runSql(`
      DELETE FROM public.restaurant_members WHERE user_id IN (${idList});
      DELETE FROM public.profiles WHERE id IN (${idList});
      DELETE FROM auth.users WHERE id IN (${idList});
    `);
  }
};

test.before(async () => {
  assertSafeLocalDbUrl(LOCAL_DB_URL);
  const ver = await runSql('SHOW server_version_num;');
  assert.equal(ver.ok, true);
  assert.ok(Number(ver.stdout) >= 170000, `Expected PostgreSQL 17+, got ${ver.stdout}`);
});

test.after(async () => {
  if (LOCAL_DB_URL) await cleanupAll();
});

for (const iso of ISOLATION_LEVELS) {
  test(`MC1 (${iso}): Concurrent first-time onboarding preserves 1 profile & exact quota/ledger parity`, async () => {
    const uid = await createTempAuthUser('mc1');
    const tag = uid.slice(0, 8);
    const [a, b] = await runSynchronizedPair(
      iso,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'First Owner', 'MC2 First A', 'mc2-f1-${tag}-a');`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'First Owner', 'MC2 First B', 'mc2-f1-${tag}-b');`
    );

    const successes = [a, b].filter((r) => r.ok);
    const failures = [a, b].filter((r) => !r.ok);
    if (iso === 'READ COMMITTED') {
      assert.equal(successes.length, 2, `Both should succeed in RC: A=${a.stderr} B=${b.stderr}`);
    } else {
      assert.ok(successes.length >= 1, `At least 1 must succeed in ${iso}: A=${a.stderr} B=${b.stderr}`);
      for (const f of failures) {
        assert.match(f.stderr, /40001|could not serialize access|CONCURRENT_MODIFICATION/i);
      }
    }

    const pCnt = await runSql(`SELECT COUNT(*) FROM public.profiles WHERE id = '${uid}';`);
    const qCnt = await runSql(`SELECT lifetime_creations_count FROM public.account_onboarding_quotas WHERE user_id = '${uid}';`);
    const lCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
    assert.equal(Number(pCnt.stdout), 1);
    assert.equal(Number(qCnt.stdout), successes.length);
    assert.equal(Number(lCnt.stdout), successes.length);
  });

  test(`MC2 (${iso}): Lifetime quota boundary (2/3 used) allows AT MOST ONE 3rd creation`, async () => {
    const uid = await createTempAuthUser('mc2');
    const tag = uid.slice(0, 8);
    for (let i = 1; i <= 2; i += 1) {
      const prep = await runSql(`
        BEGIN;
        ${authAs(uid)}
        SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Quota User', 'Seed ${i}', 'mc2-lt-${tag}-${i}');
        COMMIT;
      `);
      assert.equal(prep.ok, true, prep.stderr);
    }
    await runSql(`UPDATE public.restaurant_creation_ledger SET created_at = now() - interval '26 hours' WHERE user_id = '${uid}';`);

    const [a, b] = await runSynchronizedPair(
      iso,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Quota User', 'Race A', 'mc2-lt-${tag}-a');`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Quota User', 'Race B', 'mc2-lt-${tag}-b');`
    );

    const successes = [a, b].filter((r) => r.ok);
    const failures = [a, b].filter((r) => !r.ok);
    assert.equal(successes.length, 1, `Expected exactly 1 success in ${iso}. A=${a.stderr} B=${b.stderr}`);
    assert.equal(failures.length, 1);
    if (iso === 'READ COMMITTED') {
      assert.match(failures[0].stderr, /LIFETIME_CREATION_QUOTA_EXCEEDED|maximum limit/i);
    } else {
      assert.match(failures[0].stderr, /could not serialize access|LIFETIME_CREATION_QUOTA_EXCEEDED|CONCURRENT_MODIFICATION/i);
    }

    const qCnt = await runSql(`SELECT lifetime_creations_count FROM public.account_onboarding_quotas WHERE user_id = '${uid}';`);
    const lCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
    assert.equal(Number(qCnt.stdout), 3);
    assert.equal(Number(lCnt.stdout), 3);
  });

  test(`MC3 (${iso}): Rolling 24h quota boundary (1/2 used) allows AT MOST ONE more creation`, async () => {
    const uid = await createTempAuthUser('mc3');
    const tag = uid.slice(0, 8);
    const prep = await runSql(`
      BEGIN;
      ${authAs(uid)}
      SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Roll User', 'Roll Seed', 'mc2-rl-${tag}-1');
      COMMIT;
    `);
    assert.equal(prep.ok, true, prep.stderr);

    const [a, b] = await runSynchronizedPair(
      iso,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Roll User', 'Roll A', 'mc2-rl-${tag}-a');`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Roll User', 'Roll B', 'mc2-rl-${tag}-b');`
    );

    const successes = [a, b].filter((r) => r.ok);
    const failures = [a, b].filter((r) => !r.ok);
    assert.equal(successes.length, 1, `Expected exactly 1 success in ${iso}. A=${a.stderr} B=${b.stderr}`);
    assert.equal(failures.length, 1);
    if (iso === 'READ COMMITTED') {
      assert.match(failures[0].stderr, /ROLLING_CREATION_QUOTA_EXCEEDED|rolling limit/i);
    } else {
      assert.match(failures[0].stderr, /could not serialize access|ROLLING_CREATION_QUOTA_EXCEEDED|CONCURRENT_MODIFICATION/i);
    }

    const lCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
    assert.equal(Number(lCnt.stdout), 2);
  });

  test(`MC4 (${iso}): Concurrent identical idempotency keys create AT MOST ONE restaurant & 1 quota`, async () => {
    const uid = await createTempAuthUser('mc4');
    const tag = uid.slice(0, 8);
    const sharedReqId = randomUUID();

    const [a, b] = await runSynchronizedPair(
      iso,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Dup User', 'Same Venue', 'mc2-id-${tag}');`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Dup User', 'Same Venue', 'mc2-id-${tag}');`
    );

    const successes = [a, b].filter((r) => r.ok);
    if (iso === 'READ COMMITTED') {
      assert.equal(successes.length, 2, `Both should succeed cleanly in RC: A=${a.stderr} B=${b.stderr}`);
      const jsonA = extractJsonPayload(a.stdout);
      const jsonB = extractJsonPayload(b.stdout);
      assert.equal(jsonA.restaurant.id, jsonB.restaurant.id);
      assert.notEqual(jsonA.idempotentReplay, jsonB.idempotentReplay);
    } else {
      // Under RR/SERIALIZABLE, 1 commits and the 2nd legitimately gets 40001 (safely retryable)
      assert.ok(successes.length >= 1, `At least 1 must succeed in ${iso}: A=${a.stderr} B=${b.stderr}`);
      for (const f of [a, b].filter((r) => !r.ok)) {
        assert.match(f.stderr, /could not serialize access|CONCURRENT_MODIFICATION/i);
      }
    }

    const lCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
    assert.equal(Number(lCnt.stdout), 1);
  });

  test(`MC6 (${iso}): Profile deactivation racing onboarding leaves 0 active memberships on deactivated profile`, async () => {
    const uid = await createTempAuthUser('mc6');
    const tag = uid.slice(0, 8);
    const seedP = await runSql(`INSERT INTO public.profiles (id, full_name, is_active) VALUES ('${uid}', 'Race User', true);`);
    assert.equal(seedP.ok, true, seedP.stderr);

    const [onboardRes, deactRes] = await runSynchronizedPair(
      iso,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Race User', 'Race Cafe', 'mc2-pr-${tag}');`,
      `UPDATE public.profiles SET is_active = false WHERE id = '${uid}';`
    );

    assert.notEqual(
      onboardRes.ok,
      deactRes.ok,
      `Expected exactly 1 winner in ${iso}: onboard=${onboardRes.ok} (${onboardRes.stderr}), deact=${deactRes.ok} (${deactRes.stderr})`
    );

    const violation = await runSql(`
      SELECT COUNT(*) FROM public.restaurant_members rm
      JOIN public.profiles p ON p.id = rm.user_id
      WHERE rm.user_id = '${uid}' AND rm.is_active = true AND p.is_active = false;
    `);
    assert.equal(Number(violation.stdout), 0);
  });

  test(`MC7 (${iso}): Membership revocation (leave_restaurant) racing replay never leaks after revocation`, async () => {
    const uid = await createTempAuthUser('mc7');
    const coOwner = await createTempAuthUser('mc7co');
    const tag = uid.slice(0, 8);
    const reqId = randomUUID();

    const prep = await runSql(`
      BEGIN;
      ${authAs(uid)}
      SELECT public.onboard_restaurant_owner('${reqId}', 'Revoke Owner', 'Revoke Bistro', 'mc2-rv-${tag}');
      COMMIT;
    `);
    assert.equal(prep.ok, true, prep.stderr);
    const restId = extractJsonPayload(prep.stdout).restaurant.id;

    // Add second owner so uid can legally call leave_restaurant
    const addCo = await runSql(`
      INSERT INTO public.profiles (id, full_name, is_active) VALUES ('${coOwner}', 'Co Owner', true);
      INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active) VALUES ('${restId}', '${coOwner}', 'owner', true);
    `);
    assert.equal(addCo.ok, true, addCo.stderr);

    const [leaveRes, replayRes] = await runSynchronizedPair(
      iso,
      `${authAs(uid)} SELECT public.leave_restaurant('${restId}');`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${reqId}', 'Revoke Owner', 'Revoke Bistro', 'mc2-rv-${tag}');`
    );

    assert.ok(leaveRes.ok || replayRes.ok, `At least one must succeed in ${iso}: leave=${leaveRes.stderr} replay=${replayRes.stderr}`);
    if (!replayRes.ok) {
      assert.match(replayRes.stderr, /ONBOARDING_REPLAY_UNAUTHORIZED|could not serialize access|deadlock/i);
    }
    // After both finish, if leave committed, a subsequent replay MUST fail with ONBOARDING_REPLAY_UNAUTHORIZED
    if (leaveRes.ok) {
      const after = await runSql(`
        BEGIN;
        ${authAs(uid)}
        SELECT public.onboard_restaurant_owner('${reqId}', 'Revoke Owner', 'Revoke Bistro', 'mc2-rv-${tag}');
        COMMIT;
      `);
      assert.equal(after.ok, false);
      assert.match(after.stderr, /ONBOARDING_REPLAY_UNAUTHORIZED|no longer have active membership/i);
    }
  });

  test(`MC8 (${iso}): Restaurant deletion racing replay serializes cleanly with 0 post-deletion disclosure`, async () => {
    const uid = await createTempAuthUser('mc8');
    const tag = uid.slice(0, 8);
    const reqId = randomUUID();

    const prep = await runSql(`
      BEGIN;
      ${authAs(uid)}
      SELECT public.onboard_restaurant_owner('${reqId}', 'Del Owner', 'Del Bistro', 'mc2-dl-${tag}');
      COMMIT;
    `);
    assert.equal(prep.ok, true, prep.stderr);
    const restId = extractJsonPayload(prep.stdout).restaurant.id;

    const [delRes, replayRes] = await runSynchronizedPair(
      iso,
      `DELETE FROM public.restaurants WHERE id = '${restId}';`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${reqId}', 'Del Owner', 'Del Bistro', 'mc2-dl-${tag}');`
    );

    assert.ok(delRes.ok || replayRes.ok, `At least one must succeed in ${iso}: del=${delRes.stderr} replay=${replayRes.stderr}`);
    if (!replayRes.ok) {
      assert.match(replayRes.stderr, /ONBOARDING_RESTAURANT_DELETED|could not serialize access|deadlock/i);
    }
    if (delRes.ok) {
      const after = await runSql(`
        BEGIN;
        ${authAs(uid)}
        SELECT public.onboard_restaurant_owner('${reqId}', 'Del Owner', 'Del Bistro', 'mc2-dl-${tag}');
        COMMIT;
      `);
      assert.equal(after.ok, false);
      assert.match(after.stderr, /ONBOARDING_RESTAURANT_DELETED|no longer exists/i);
    }
  });
}

for (const iso of ['READ COMMITTED', 'REPEATABLE READ']) {
  test(`MC5 (${iso}): Concurrent conflicting idempotency keys allow 1 creation & reject 1`, async () => {
    const uid = await createTempAuthUser('mc5');
    const tag = uid.slice(0, 8);
    const sharedReqId = randomUUID();

    const [a, b] = await runSynchronizedPair(
      iso,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Conflict User', 'Venue Alpha', 'mc2-cf-${tag}-a');`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Conflict User', 'Venue Beta', 'mc2-cf-${tag}-b');`
    );

    const successes = [a, b].filter((r) => r.ok);
    const failures = [a, b].filter((r) => !r.ok);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    assert.match(failures[0].stderr, /IDEMPOTENCY_KEY_CONFLICT|could not serialize access|CONCURRENT_MODIFICATION/i);

    const lCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
    assert.equal(Number(lCnt.stdout), 1);
  });
}

test('MC9: Committed onboarding + simulated lost response & retry recovers identically with 0 extra quota', async () => {
  const uid = await createTempAuthUser('mc9');
  const tag = uid.slice(0, 8);
  const reqId = randomUUID();

  const first = await runSql(`
    BEGIN;
    ${authAs(uid)}
    SELECT public.onboard_restaurant_owner('${reqId}', 'Lost Resp User', 'Recovered Bistro', 'mc2-lr-${tag}');
    COMMIT;
  `);
  assert.equal(first.ok, true, first.stderr);
  const firstJson = extractJsonPayload(first.stdout);

  const retry = await runSql(`
    BEGIN;
    ${authAs(uid)}
    SELECT public.onboard_restaurant_owner('${reqId}', 'Lost Resp User', 'Recovered Bistro', 'mc2-lr-${tag}');
    COMMIT;
  `);
  assert.equal(retry.ok, true, retry.stderr);
  const retryJson = extractJsonPayload(retry.stdout);

  assert.equal(retryJson.restaurant.id, firstJson.restaurant.id);
  assert.equal(retryJson.idempotentReplay, true);
  assert.equal(retryJson.quota.lifetimeUsed, 1);
});
