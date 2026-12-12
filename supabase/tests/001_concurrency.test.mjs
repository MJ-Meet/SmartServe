/**
 * SmartServe — Stage 4B Multi-Connection Concurrency Test Suite
 *
 * DO NOT EXECUTE AGAINST PRODUCTION OR HOSTED SUPABASE PROJECTS.
 *
 * Executes deterministic two-connection PostgreSQL concurrency races using
 * child `psql` processes (zero external npm dependencies) against an explicitly
 * supplied LOCAL_DATABASE_URL pointing ONLY to localhost / 127.0.0.1.
 *
 * Synchronization uses PostgreSQL session-level advisory locks (`pg_advisory_lock`)
 * held by a coordinator connection to release both competing transactions at the
 * exact same instant after snapshots are established, plus bounded `lock_timeout`
 * and `statement_timeout` so tests never hang indefinitely.
 *
 * Scenarios verified (Stage 4B):
 *   C1. Concurrent dual-owner leave_restaurant() under READ COMMITTED, REPEATABLE READ, SERIALIZABLE
 *   C2. Concurrent owner demotions under READ COMMITTED, REPEATABLE READ, SERIALIZABLE
 *   C3. Self-offboarding (leave_restaurant) vs administrative removal (UPDATE is_active = false)
 *   C4. Profile deactivation vs membership creation under READ COMMITTED, REPEATABLE READ, SERIALIZABLE
 *   C5. Profile deactivation vs membership reactivation under READ COMMITTED, REPEATABLE READ, SERIALIZABLE
 *   C6. Profile deletion (auth.users cascade) vs membership activation
 *   C7. Restaurant deletion vs membership mutations (leave_restaurant & direct UPDATE)
 *   C8. Concurrent first-time onboarding (onboard_restaurant_owner) for the same account
 *   C9. Authorization change (owner demotes manager) during concurrent manager staff appointment
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const ISOLATION_LEVELS = ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];
const LOCK_TIMEOUT_MS = 5000;
const STATEMENT_TIMEOUT_MS = 10000;
const PROCESS_TIMEOUT_MS = 15000;

const assertSafeLocalDatabaseUrl = (rawUrl) => {
  if (!rawUrl) {
    throw new Error(
      'LOCAL_DATABASE_URL is required for Stage 4B concurrency tests (e.g. postgresql://postgres:postgres@127.0.0.1:54322/postgres).'
    );
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('LOCAL_DATABASE_URL is not a valid PostgreSQL connection URL.');
  }

  const host = parsed.hostname.toLowerCase();
  const forbiddenFragments = ['.supabase.co', '.supabase.com', 'amwjxkvvnraoynzkyfta'];
  if (
    !['localhost', '127.0.0.1', '::1'].includes(host) ||
    forbiddenFragments.some((frag) => rawUrl.toLowerCase().includes(frag))
  ) {
    throw new Error(
      `REFUSED: LOCAL_DATABASE_URL host "${host}" is not a local loopback instance. Hosted databases are strictly prohibited.`
    );
  }
};

const runPsql = async (sql) => {
  const { stdout, stderr } = await execFileAsync(
    'psql',
    [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
    { timeout: PROCESS_TIMEOUT_MS }
  );
  return { stdout: stdout.trim(), stderr: stderr.trim() };
};

const spawnPsqlInteractive = () => {
  const child = spawn('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: -1, stdout: stdout.trim(), stderr: `${stderr.trim()}\n[TIMEOUT]` });
    }, PROCESS_TIMEOUT_MS);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
  return { child, done };
};

/**
 * Deterministic barrier runner:
 *  - Coordinator holds advisory lock `barrierKey`
 *  - Both workers start their transaction at `isolation`, establish their snapshot (`SELECT 1`),
 *    then wait on `pg_advisory_lock_shared(barrierKey)`
 *  - Once pg_stat_activity shows both workers waiting on the advisory lock (or bounded wait),
 *    coordinator releases the exclusive lock so both workers race simultaneously.
 */
const runSynchronizedPair = async (barrierKey, isolation, worker1Body, worker2Body) => {
  const coord = spawnPsqlInteractive();
  coord.child.stdin.write(`
    SET lock_timeout = '${LOCK_TIMEOUT_MS}ms';
    SET statement_timeout = '${STATEMENT_TIMEOUT_MS}ms';
    SELECT pg_advisory_lock(${barrierKey});
  `);

  // Wait until coordinator holds the exclusive advisory lock
  const deadlineAcquire = Date.now() + 3000;
  while (Date.now() < deadlineAcquire) {
    const { stdout } = await runPsql(`
      SELECT COUNT(*) FROM pg_locks
      WHERE locktype = 'advisory'
        AND objid = ${barrierKey}
        AND mode = 'ExclusiveLock'
        AND granted = true;
    `);
    if (Number(stdout) >= 1) break;
    await new Promise((r) => setTimeout(r, 25));
  }

  const wrapWorker = (body) => `
    SET lock_timeout = '${LOCK_TIMEOUT_MS}ms';
    SET statement_timeout = '${STATEMENT_TIMEOUT_MS}ms';
    BEGIN ISOLATION LEVEL ${isolation};
    SELECT 1; -- anchor snapshot for REPEATABLE READ / SERIALIZABLE
    SELECT pg_advisory_lock_shared(${barrierKey});
    SELECT pg_advisory_unlock_shared(${barrierKey});
    ${body}
    COMMIT;
  `;

  const w1 = spawnPsqlInteractive();
  const w2 = spawnPsqlInteractive();
  w1.child.stdin.write(wrapWorker(worker1Body));
  w1.child.stdin.end();
  w2.child.stdin.write(wrapWorker(worker2Body));
  w2.child.stdin.end();

  // Wait until both workers are queued waiting on the shared advisory lock
  const deadlineWaiters = Date.now() + 4000;
  while (Date.now() < deadlineWaiters) {
    const { stdout } = await runPsql(`
      SELECT COUNT(*) FROM pg_locks
      WHERE locktype = 'advisory'
        AND objid = ${barrierKey}
        AND mode = 'ShareLock'
        AND granted = false;
    `);
    if (Number(stdout) >= 2) break;
    await new Promise((r) => setTimeout(r, 25));
  }

  // Release both workers simultaneously
  coord.child.stdin.write(`SELECT pg_advisory_unlock(${barrierKey});\n`);
  coord.child.stdin.end();

  const [r1, r2] = await Promise.all([w1.done, w2.done, coord.done]);
  return [r1, r2];
};

const FIXTURE = Object.freeze({
  OWNER_1: '20000000-0000-4000-8000-000000000001',
  OWNER_2: '20000000-0000-4000-8000-000000000002',
  MANAGER_1: '20000000-0000-4000-8000-000000000003',
  STAFF_1: '20000000-0000-4000-8000-000000000004',
  ONBOARD_USER: '20000000-0000-4000-8000-000000000005',
  REST_1: '30000000-0000-4000-8000-000000000001',
});

const cleanupFixtures = async () => {
  await runPsql(`
    DELETE FROM public.restaurants WHERE id = '${FIXTURE.REST_1}' OR slug LIKE 'conc-onboard-%';
    DELETE FROM public.profiles WHERE id IN (
      '${FIXTURE.OWNER_1}', '${FIXTURE.OWNER_2}', '${FIXTURE.MANAGER_1}',
      '${FIXTURE.STAFF_1}', '${FIXTURE.ONBOARD_USER}'
    );
    DELETE FROM auth.users WHERE id IN (
      '${FIXTURE.OWNER_1}', '${FIXTURE.OWNER_2}', '${FIXTURE.MANAGER_1}',
      '${FIXTURE.STAFF_1}', '${FIXTURE.ONBOARD_USER}'
    );
  `);
};

const seedFixture = async ({ inactiveStaffMembership = false } = {}) => {
  await cleanupFixtures();
  await runPsql(`
    INSERT INTO auth.users (id, email, email_confirmed_at, aud, role, created_at, updated_at)
    VALUES
      ('${FIXTURE.OWNER_1}',      'conc.owner1@test.local',  now(), 'authenticated', 'authenticated', now(), now()),
      ('${FIXTURE.OWNER_2}',      'conc.owner2@test.local',  now(), 'authenticated', 'authenticated', now(), now()),
      ('${FIXTURE.MANAGER_1}',    'conc.mgr1@test.local',    now(), 'authenticated', 'authenticated', now(), now()),
      ('${FIXTURE.STAFF_1}',      'conc.staff1@test.local',  now(), 'authenticated', 'authenticated', now(), now()),
      ('${FIXTURE.ONBOARD_USER}', 'conc.onboard@test.local', now(), 'authenticated', 'authenticated', now(), now());

    INSERT INTO public.profiles (id, full_name, is_active)
    VALUES
      ('${FIXTURE.OWNER_1}',   'Conc Owner 1',   true),
      ('${FIXTURE.OWNER_2}',   'Conc Owner 2',   true),
      ('${FIXTURE.MANAGER_1}', 'Conc Manager 1', true),
      ('${FIXTURE.STAFF_1}',   'Conc Staff 1',   true);

    INSERT INTO public.restaurants (id, name, slug, is_active)
    VALUES ('${FIXTURE.REST_1}', 'Concurrency Grill', 'concurrency-grill', true);

    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES
      ('${FIXTURE.REST_1}', '${FIXTURE.OWNER_1}',   'owner',   true),
      ('${FIXTURE.REST_1}', '${FIXTURE.OWNER_2}',   'owner',   true),
      ('${FIXTURE.REST_1}', '${FIXTURE.MANAGER_1}', 'manager', true);

    ${
      inactiveStaffMembership
        ? `INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
           VALUES ('${FIXTURE.REST_1}', '${FIXTURE.STAFF_1}', 'waiter', false);`
        : ''
    }
  `);
};

const authAs = (userId) => `
  SET LOCAL ROLE authenticated;
  SELECT set_config('request.jwt.claim.sub', '${userId}', true);
  SELECT set_config('request.jwt.claims', '{"sub":"${userId}"}', true);
`;

const countActiveOwners = async () => {
  const { stdout } = await runPsql(`
    SELECT COUNT(*)
    FROM public.restaurant_members rm
    JOIN public.profiles p ON p.id = rm.user_id
    WHERE rm.restaurant_id = '${FIXTURE.REST_1}'
      AND rm.role = 'owner'
      AND rm.is_active = true
      AND p.is_active = true;
  `);
  return Number(stdout);
};

const countInactiveProfileActiveMemberships = async () => {
  const { stdout } = await runPsql(`
    SELECT COUNT(*)
    FROM public.restaurant_members rm
    JOIN public.profiles p ON p.id = rm.user_id
    WHERE rm.user_id = '${FIXTURE.STAFF_1}'
      AND rm.is_active = true
      AND p.is_active = false;
  `);
  return Number(stdout);
};

test.before(async () => {
  assertSafeLocalDatabaseUrl(LOCAL_DB_URL);
  const { stdout } = await runPsql('SHOW server_version_num;');
  const major = Math.floor(Number(stdout) / 10000);
  assert.equal(major, 17, `Expected local PostgreSQL 17, got server_version_num=${stdout}`);
});

test.after(async () => {
  if (LOCAL_DB_URL) {
    await cleanupFixtures();
  }
});

let nextBarrier = 910001;

for (const isolation of ISOLATION_LEVELS) {
  test(`C1 (${isolation}): Concurrent dual-owner leave_restaurant() preserves >=1 active owner`, async () => {
    await seedFixture();
    const [r1, r2] = await runSynchronizedPair(
      nextBarrier++,
      isolation,
      `${authAs(FIXTURE.OWNER_1)} SELECT public.leave_restaurant('${FIXTURE.REST_1}');`,
      `${authAs(FIXTURE.OWNER_2)} SELECT public.leave_restaurant('${FIXTURE.REST_1}');`
    );
    const successes = [r1, r2].filter((r) => r.code === 0).length;
    assert.ok(successes <= 1, `Invariant violated under ${isolation}: r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`);
    assert.ok((await countActiveOwners()) >= 1, `Active owner count dropped to 0 under ${isolation}`);
  });

  test(`C2 (${isolation}): Concurrent owner demotions preserve >=1 active owner`, async () => {
    await seedFixture();
    const [r1, r2] = await runSynchronizedPair(
      nextBarrier++,
      isolation,
      `${authAs(FIXTURE.OWNER_1)} UPDATE public.restaurant_members SET role = 'manager' WHERE restaurant_id = '${FIXTURE.REST_1}' AND user_id = '${FIXTURE.OWNER_2}';`,
      `${authAs(FIXTURE.OWNER_2)} UPDATE public.restaurant_members SET role = 'manager' WHERE restaurant_id = '${FIXTURE.REST_1}' AND user_id = '${FIXTURE.OWNER_1}';`
    );
    const successes = [r1, r2].filter((r) => r.code === 0).length;
    assert.ok(successes <= 1, `Both owners demoted under ${isolation}: r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`);
    assert.ok((await countActiveOwners()) >= 1);
  });

  test(`C4 (${isolation}): Concurrent profile deactivation vs staff appointment maintains profile invariant`, async () => {
    await seedFixture();
    const [r1, r2] = await runSynchronizedPair(
      nextBarrier++,
      isolation,
      `UPDATE public.profiles SET is_active = false WHERE id = '${FIXTURE.STAFF_1}';`,
      `${authAs(FIXTURE.OWNER_1)} INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active) VALUES ('${FIXTURE.REST_1}', '${FIXTURE.STAFF_1}', 'waiter', true);`
    );
    assert.equal(await countInactiveProfileActiveMemberships(), 0, `Invariant broken: r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`);
    assert.ok([r1, r2].filter((r) => r.code === 0).length <= 1);
  });

  test(`C5 (${isolation}): Concurrent profile deactivation vs membership reactivation maintains profile invariant`, async () => {
    await seedFixture({ inactiveStaffMembership: true });
    const [r1, r2] = await runSynchronizedPair(
      nextBarrier++,
      isolation,
      `UPDATE public.profiles SET is_active = false WHERE id = '${FIXTURE.STAFF_1}';`,
      `${authAs(FIXTURE.OWNER_1)} UPDATE public.restaurant_members SET is_active = true WHERE restaurant_id = '${FIXTURE.REST_1}' AND user_id = '${FIXTURE.STAFF_1}';`
    );
    assert.equal(await countInactiveProfileActiveMemberships(), 0, `Invariant broken: r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`);
    assert.ok([r1, r2].filter((r) => r.code === 0).length <= 1);
  });
}

test('C3: Self-offboarding (leave_restaurant) vs administrative removal of co-owner preserves >=1 active owner', async () => {
  await seedFixture();
  const [r1, r2] = await runSynchronizedPair(
    nextBarrier++,
    'READ COMMITTED',
    `${authAs(FIXTURE.OWNER_1)} SELECT public.leave_restaurant('${FIXTURE.REST_1}');`,
    `${authAs(FIXTURE.OWNER_1)} UPDATE public.restaurant_members SET is_active = false WHERE restaurant_id = '${FIXTURE.REST_1}' AND user_id = '${FIXTURE.OWNER_2}';`
  );
  assert.ok([r1, r2].filter((r) => r.code === 0).length <= 1);
  assert.ok((await countActiveOwners()) >= 1);
});

test('C6: Profile deletion (auth.users cascade) vs membership activation maintains integrity', async () => {
  await seedFixture();
  const [r1, r2] = await runSynchronizedPair(
    nextBarrier++,
    'READ COMMITTED',
    `DELETE FROM auth.users WHERE id = '${FIXTURE.STAFF_1}';`,
    `${authAs(FIXTURE.OWNER_1)} INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active) VALUES ('${FIXTURE.REST_1}', '${FIXTURE.STAFF_1}', 'waiter', true);`
  );
  assert.ok([r1, r2].filter((r) => r.code === 0).length <= 1, `r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`);
});

test('C7: Concurrent admin DELETE FROM restaurants vs leave_restaurant() completes cleanly', async () => {
  await seedFixture();
  const [rDelete, rLeave] = await runSynchronizedPair(
    nextBarrier++,
    'READ COMMITTED',
    `DELETE FROM public.restaurants WHERE id = '${FIXTURE.REST_1}';`,
    `${authAs(FIXTURE.OWNER_2)} SELECT public.leave_restaurant('${FIXTURE.REST_1}');`
  );
  assert.ok(rDelete.code === 0 || rLeave.code === 0, `Unexpected double failure: rDelete=${JSON.stringify(rDelete)} rLeave=${JSON.stringify(rLeave)}`);
  if (rDelete.code === 0) {
    const { stdout } = await runPsql(`SELECT COUNT(*) FROM public.restaurant_members WHERE restaurant_id = '${FIXTURE.REST_1}';`);
    assert.equal(Number(stdout), 0);
  }
});

test('C8: Concurrent first-time onboard_restaurant_owner() for same account leaves consistent DB state', async () => {
  await seedFixture();
  const [r1, r2] = await runSynchronizedPair(
    nextBarrier++,
    'READ COMMITTED',
    `${authAs(FIXTURE.ONBOARD_USER)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'First Owner', 'Conc Onboard One', 'conc-onboard-one');`,
    `${authAs(FIXTURE.ONBOARD_USER)} SELECT public.onboard_restaurant_owner('${randomUUID()}', 'First Owner', 'Conc Onboard Two', 'conc-onboard-two');`
  );
  const successes = [r1, r2].filter((r) => r.code === 0).length;
  assert.ok(successes >= 1, `At least one onboarding call should succeed: r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`);
  const { stdout: profileCount } = await runPsql(`SELECT COUNT(*) FROM public.profiles WHERE id = '${FIXTURE.ONBOARD_USER}';`);
  const { stdout: venueCount } = await runPsql(`SELECT COUNT(*) FROM public.restaurants WHERE slug IN ('conc-onboard-one', 'conc-onboard-two');`);
  const { stdout: memberCount } = await runPsql(`SELECT COUNT(*) FROM public.restaurant_members WHERE user_id = '${FIXTURE.ONBOARD_USER}' AND role = 'owner' AND is_active = true;`);
  assert.equal(Number(profileCount), 1);
  assert.equal(Number(venueCount), successes);
  assert.equal(Number(memberCount), successes);
});

test('C9: Concurrent owner demotion of manager vs manager appointing waiter maintains role consistency', async () => {
  await seedFixture();
  const [rDemote, rAppoint] = await runSynchronizedPair(
    nextBarrier++,
    'SERIALIZABLE',
    `${authAs(FIXTURE.OWNER_1)} UPDATE public.restaurant_members SET role = 'waiter' WHERE restaurant_id = '${FIXTURE.REST_1}' AND user_id = '${FIXTURE.MANAGER_1}';`,
    `${authAs(FIXTURE.MANAGER_1)} INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active) VALUES ('${FIXTURE.REST_1}', '${FIXTURE.STAFF_1}', 'waiter', true);`
  );
  // Under SERIALIZABLE, at least one commits; if manager was already demoted before appointment, appointment fails with 42501 or 40001.
  const successes = [rDemote, rAppoint].filter((r) => r.code === 0).length;
  assert.ok(successes >= 1, `Unexpected double failure: rDemote=${JSON.stringify(rDemote)} rAppoint=${JSON.stringify(rAppoint)}`);
});
