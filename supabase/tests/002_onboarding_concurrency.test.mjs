/**
 * SmartServe — Migration 002 Deterministic Multi-Connection Concurrency Tests
 *
 * Executes strictly against a disposable local PostgreSQL 17 instance via
 * independent `psql` connections synchronized with real SQL lock barriers.
 *
 * Covers all 7 scenarios in Phase 2.2 Section 20 across READ COMMITTED,
 * REPEATABLE READ, and SERIALIZABLE:
 *   MC1. Simultaneous first-time onboarding (different request IDs) under READ COMMITTED
 *   MC2. Concurrent requests near lifetime quota (2/3 used -> 2 simultaneous requests -> max 1 succeeds)
 *        under READ COMMITTED, REPEATABLE READ, and SERIALIZABLE
 *   MC3. Concurrent requests near rolling 24h quota (1/2 used -> 2 simultaneous requests -> max 1 succeeds)
 *   MC4. Simultaneous duplicate request IDs (identical payload) -> creates AT MOST ONE restaurant
 *   MC5. Simultaneous duplicate request IDs (conflicting payloads) -> 1 succeeds, 1 IDEMPOTENCY_KEY_CONFLICT / 40001
 *   MC6. Profile deactivation racing against onboarding -> zero active membership on deactivated profile
 *   MC7. Successful commit followed by simulated lost response & retry -> idempotent recovery, 0 extra quota
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';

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

const runSql = async (sql, { timeoutMs = 15000 } = {}) => {
  try {
    const { stdout, stderr } = await execFileAsync(
      'psql',
      [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
      { timeout: timeoutMs }
    );
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    return {
      ok: false,
      stdout: (err.stdout || '').trim(),
      stderr: (err.stderr || '').trim(),
      message: err.message,
    };
  }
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

const USERS = {
  FIRST_TIME: '40000000-0000-4000-8000-000000000001',
  LIFETIME_RC: '40000000-0000-4000-8000-000000000002',
  LIFETIME_RR: '40000000-0000-4000-8000-000000000003',
  LIFETIME_SER: '40000000-0000-4000-8000-000000000004',
  ROLLING_RC: '40000000-0000-4000-8000-000000000005',
  DUP_SAME: '40000000-0000-4000-8000-000000000006',
  DUP_CONFLICT: '40000000-0000-4000-8000-000000000007',
  PROFILE_RACE: '40000000-0000-4000-8000-000000000008',
  LOST_RESP: '40000000-0000-4000-8000-000000000009',
};

const cleanupFixtures = async () => {
  const ids = Object.values(USERS)
    .map((id) => `'${id}'`)
    .join(',');
  await runSql(`
    DELETE FROM public.restaurants WHERE slug LIKE 'mc2-%';
    DELETE FROM public.restaurant_members WHERE user_id IN (${ids});
    DELETE FROM public.profiles WHERE id IN (${ids});
    DELETE FROM auth.users WHERE id IN (${ids});
  `);
};

const seedUsers = async () => {
  const values = Object.entries(USERS)
    .map(
      ([name, id]) =>
        `('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'mc2.${name.toLowerCase()}@local.test', 'x', now(), '{}'::jsonb, '{}'::jsonb, now(), now())`
    )
    .join(',\n');

  const res = await runSql(`
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) VALUES ${values};
  `);
  assert.equal(res.ok, true, `Seed failed: ${res.stderr}`);
};

const runBarrierPair = async (isoLevel, sqlA, sqlB) => {
  const gateKey = Math.floor(Math.random() * 1_000_000_000) + 100000;
  // Session 1 takes a session-level advisory lock, then we launch A and B which both
  // wait on pg_advisory_lock_shared(gateKey) BEFORE starting their transaction so both
  // enter the target RPC simultaneously when the barrier is released.
  // Even simpler & deterministic: launch both inside BEGIN ISOLATION LEVEL ...,
  // take an explicit snapshot SELECT 1 (forces snapshot start for RR/SERIALIZABLE!),
  // then both hit the RPC concurrently using Promise.all + small barrier wait via pg_sleep(0.15)
  // inside the first tx? Better: use a real advisory lock holder connection!
  const holderDone = runSql(`
    SELECT pg_advisory_lock(${gateKey});
    SELECT pg_sleep(0.45);
    SELECT pg_advisory_unlock(${gateKey});
  `);

  // Give holder 120ms to acquire gateKey before workers wait on it
  await new Promise((r) => setTimeout(r, 120));

  const wrap = (body) => `
    BEGIN ISOLATION LEVEL ${isoLevel};
    SELECT 1;
    SELECT pg_advisory_xact_lock_shared(${gateKey});
    ${body}
    COMMIT;
  `;

  const [resA, resB] = await Promise.all([runSql(wrap(sqlA)), runSql(wrap(sqlB))]);
  await holderDone;
  return [resA, resB];
};

test.before(async () => {
  assertSafeLocalDbUrl(LOCAL_DB_URL);
  const ver = await runSql("SHOW server_version_num;");
  assert.equal(ver.ok, true);
  assert.ok(Number(ver.stdout) >= 170000, `Expected PostgreSQL 17+, got ${ver.stdout}`);
  await cleanupFixtures();
  await seedUsers();
});

test.after(async () => {
  if (LOCAL_DB_URL) await cleanupFixtures();
});

test('MC1: Simultaneous first-time onboarding (2 distinct request IDs) under READ COMMITTED creates 1 profile & 2 restaurants cleanly', async () => {
  const r1 = randomUUID();
  const r2 = randomUUID();
  const [a, b] = await runBarrierPair(
    'READ COMMITTED',
    `${authAs(USERS.FIRST_TIME)} SELECT public.onboard_restaurant_owner('${r1}', 'First Owner', 'MC2 First One', 'mc2-first-one');`,
    `${authAs(USERS.FIRST_TIME)} SELECT public.onboard_restaurant_owner('${r2}', 'First Owner', 'MC2 First Two', 'mc2-first-two');`
  );

  assert.equal(a.ok, true, `Tx A failed: ${a.stderr}`);
  assert.equal(b.ok, true, `Tx B failed: ${b.stderr}`);

  const profileCnt = await runSql(`SELECT COUNT(*) FROM public.profiles WHERE id = '${USERS.FIRST_TIME}';`);
  const quotaCnt = await runSql(`SELECT lifetime_creations_count FROM public.account_onboarding_quotas WHERE user_id = '${USERS.FIRST_TIME}';`);
  const ledgerCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${USERS.FIRST_TIME}';`);
  assert.equal(profileCnt.stdout, '1');
  assert.equal(quotaCnt.stdout, '2');
  assert.equal(ledgerCnt.stdout, '2');
});

for (const [isoLevel, userKey, slugPrefix] of [
  ['READ COMMITTED', 'LIFETIME_RC', 'mc2-lrc'],
  ['REPEATABLE READ', 'LIFETIME_RR', 'mc2-lrr'],
  ['SERIALIZABLE', 'LIFETIME_SER', 'mc2-lser'],
]) {
  test(`MC2 (${isoLevel}): Concurrent requests near lifetime quota (2/3 used) allow AT MOST ONE 3rd creation`, async () => {
    const uid = USERS[userKey];
    // Pre-create 2 restaurants aged >25h so rolling quota is 0 and lifetime is 2/3
    for (let i = 1; i <= 2; i += 1) {
      const prep = await runSql(`
        BEGIN;
        ${authAs(uid)}
        SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Quota User', 'Seed ${i}', '${slugPrefix}-seed-${i}');
        COMMIT;
      `);
      assert.equal(prep.ok, true, prep.stderr);
    }
    await runSql(`UPDATE public.restaurant_creation_ledger SET created_at = now() - interval '26 hours' WHERE user_id = '${uid}';`);

    const [a, b] = await runBarrierPair(
      isoLevel,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Quota User', 'Race Three A', '${slugPrefix}-race-a');`,
      `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Quota User', 'Race Three B', '${slugPrefix}-race-b');`
    );

    const successes = [a, b].filter((r) => r.ok);
    const failures = [a, b].filter((r) => !r.ok);
    assert.equal(successes.length, 1, `Expected exactly 1 success under ${isoLevel}, got ${successes.length}. A=${a.stderr} B=${b.stderr}`);
    assert.equal(failures.length, 1);

    if (isoLevel === 'READ COMMITTED') {
      assert.match(failures[0].stderr, /LIFETIME_CREATION_QUOTA_EXCEEDED|maximum limit/i);
    } else {
      assert.match(
        failures[0].stderr,
        /could not serialize access|LIFETIME_CREATION_QUOTA_EXCEEDED|CONCURRENT_MODIFICATION/i
      );
    }

    const finalQuota = await runSql(`SELECT lifetime_creations_count FROM public.account_onboarding_quotas WHERE user_id = '${uid}';`);
    const finalLedger = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
    assert.equal(finalQuota.stdout, '3', 'Lifetime quota must never exceed 3');
    assert.equal(finalLedger.stdout, '3', 'Ledger rows must never exceed 3');
  });
}

test('MC3: Concurrent requests near rolling 24h quota (1/2 used) under READ COMMITTED allow AT MOST ONE more creation', async () => {
  const uid = USERS.ROLLING_RC;
  const prep = await runSql(`
    BEGIN;
    ${authAs(uid)}
    SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Roll User', 'Roll Seed 1', 'mc2-roll-seed-1');
    COMMIT;
  `);
  assert.equal(prep.ok, true, prep.stderr);

  const [a, b] = await runBarrierPair(
    'READ COMMITTED',
    `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Roll User', 'Roll Race A', 'mc2-roll-race-a');`,
    `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Roll User', 'Roll Race B', 'mc2-roll-race-b');`
  );

  const successes = [a, b].filter((r) => r.ok);
  const failures = [a, b].filter((r) => !r.ok);
  assert.equal(successes.length, 1, `Expected 1 success, got ${successes.length}`);
  assert.equal(failures.length, 1);
  assert.match(failures[0].stderr, /ROLLING_CREATION_QUOTA_EXCEEDED|rolling limit/i);

  const ledgerCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
  assert.equal(ledgerCnt.stdout, '2');
});

test('MC4: Simultaneous duplicate request IDs with identical payload create AT MOST ONE restaurant & consume 1 quota', async () => {
  const uid = USERS.DUP_SAME;
  const sharedReqId = randomUUID();

  const [a, b] = await runBarrierPair(
    'READ COMMITTED',
    `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Dup User', 'Same Venue', 'mc2-same-venue');`,
    `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Dup User', 'Same Venue', 'mc2-same-venue');`
  );

  assert.equal(a.ok, true, `Tx A failed: ${a.stderr}`);
  assert.equal(b.ok, true, `Tx B failed: ${b.stderr}`);

  const jsonA = extractJsonPayload(a.stdout);
  const jsonB = extractJsonPayload(b.stdout);
  assert.equal(jsonA.restaurant.id, jsonB.restaurant.id, 'Both must return the exact same restaurant ID');
  assert.notEqual(jsonA.idempotentReplay, jsonB.idempotentReplay, 'Exactly one must be fresh and one replay');

  const ledgerCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
  assert.equal(ledgerCnt.stdout, '1');
});

test('MC5: Simultaneous duplicate request IDs with conflicting payloads -> 1 succeeds, 1 fails IDEMPOTENCY_KEY_CONFLICT', async () => {
  const uid = USERS.DUP_CONFLICT;
  const sharedReqId = randomUUID();

  const [a, b] = await runBarrierPair(
    'READ COMMITTED',
    `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Conflict User', 'Venue Alpha', 'mc2-conflict-a');`,
    `${authAs(uid)} SELECT public.onboard_restaurant_owner('${sharedReqId}', 'Conflict User', 'Venue Beta', 'mc2-conflict-b');`
  );

  const successes = [a, b].filter((r) => r.ok);
  const failures = [a, b].filter((r) => !r.ok);
  assert.equal(successes.length, 1);
  assert.equal(failures.length, 1);
  assert.match(failures[0].stderr, /IDEMPOTENCY_KEY_CONFLICT|different details/i);

  const ledgerCnt = await runSql(`SELECT COUNT(*) FROM public.restaurant_creation_ledger WHERE user_id = '${uid}';`);
  assert.equal(ledgerCnt.stdout, '1');
});

test('MC6: Profile deactivation racing against onboarding never leaves an active membership on a deactivated profile', async () => {
  const uid = USERS.PROFILE_RACE;
  const seedProf = await runSql(`INSERT INTO public.profiles (id, full_name, is_active) VALUES ('${uid}', 'Race User', true);`);
  assert.equal(seedProf.ok, true, seedProf.stderr);

  const [onboardRes, deactRes] = await runBarrierPair(
    'READ COMMITTED',
    `${authAs(uid)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Race User', 'Race Cafe', 'mc2-prof-race');`,
    `UPDATE public.profiles SET is_active = false WHERE id = '${uid}';`
  );

  // Exactly one must win and the other must be rejected (zero deadlocks, zero invariant breach)
  assert.notEqual(onboardRes.ok, deactRes.ok, `Expected exactly one winner. onboard=${onboardRes.ok} (${onboardRes.stderr}), deact=${deactRes.ok} (${deactRes.stderr})`);

  const invariantViolation = await runSql(`
    SELECT COUNT(*)
    FROM public.restaurant_members rm
    JOIN public.profiles p ON p.id = rm.user_id
    WHERE rm.user_id = '${uid}' AND rm.is_active = true AND p.is_active = false;
  `);
  assert.equal(invariantViolation.stdout, '0', 'Deactivated profile must NEVER hold an active membership');
});

test('MC7: Successful commit followed by simulated lost response & retry recovers identically with 0 extra quota', async () => {
  const uid = USERS.LOST_RESP;
  const reqId = randomUUID();

  const first = await runSql(`
    BEGIN;
    ${authAs(uid)}
    SELECT public.onboard_restaurant_owner('${reqId}', 'Lost Resp User', 'Recovered Bistro', 'mc2-recovered-bistro');
    COMMIT;
  `);
  assert.equal(first.ok, true, first.stderr);
  const firstJson = extractJsonPayload(first.stdout);

  // Retry after client lost HTTP response
  const retry = await runSql(`
    BEGIN;
    ${authAs(uid)}
    SELECT public.onboard_restaurant_owner('${reqId}', 'Lost Resp User', 'Recovered Bistro', 'mc2-recovered-bistro');
    COMMIT;
  `);
  assert.equal(retry.ok, true, retry.stderr);
  const retryJson = extractJsonPayload(retry.stdout);

  assert.equal(retryJson.restaurant.id, firstJson.restaurant.id);
  assert.equal(retryJson.idempotentReplay, true);
  assert.equal(retryJson.quota.lifetimeUsed, 1);
});
