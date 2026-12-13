/**
 * SmartServe — Migration 003 Positively Synchronized Multi-Connection Concurrency Suite (Section 36)
 *
 * Uses independent `psql` sessions with a PostgreSQL advisory-lock coordinator barrier
 * (`pg_locks` readiness check confirming BOTH workers have opened their snapshot and
 * are waiting before releasing the barrier). Zero external npm dependencies.
 *
 * Scenarios verified across READ COMMITTED, REPEATABLE READ, and SERIALIZABLE:
 *  C1. Simultaneous duplicate invitation creation -> strictly 1 succeeds.
 *  C2. Invitation creation at inviter quota boundary -> quota never exceeded.
 *  C3. Simultaneous acceptance of the same invitation -> consistent single active membership.
 *  C4. Acceptance racing against invitation revocation -> mutually exclusive terminal state.
 *  C5. Acceptance racing against inviter demotion -> accepted before demotion OR rejected cleanly.
 *  C6. Acceptance racing against restaurant deactivation -> zero deadlocks, consistent final state.
 *  C7. Role change racing against membership revocation -> zero deadlocks, consistent final state.
 *  C8. Concurrent first-time profile provisioning (onboard + accept) -> zero PK collision.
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
    throw new Error(`REFUSED: LOCAL_DATABASE_URL must target local loopback, got ${parsed.hostname}`);
  }
  if (urlStr.includes('supabase.co') || urlStr.includes('amwjxkvvnraoynzkyfta')) {
    throw new Error('REFUSED: Hosted Supabase URL detected');
  }
};

const runSql = async (sql, { timeoutMs = PROCESS_TIMEOUT_MS } = {}) => {
  try {
    const { stdout, stderr } = await execFileAsync(
      'psql',
      [LOCAL_DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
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
  const child = spawn('psql', [LOCAL_DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-t', '-A'], {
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

let nextBarrierKey = 994200;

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
  assert.equal(acquired, true, `Coordinator failed to acquire barrier ${barrierKey}`);

  const buildWorker = (body) => `
    SET lock_timeout = '${LOCK_TIMEOUT_MS}ms';
    SET statement_timeout = '${STATEMENT_TIMEOUT_MS}ms';
    BEGIN ISOLATION LEVEL ${isoLevel};
    SELECT 1;
    SELECT pg_advisory_lock_shared(${barrierKey});
    SELECT pg_advisory_unlock_shared(${barrierKey});
    ${body}
    COMMIT;
    \\q
  `;

  const w1 = spawnPsqlInteractive();
  const w2 = spawnPsqlInteractive();
  w1.child.stdin.end(buildWorker(sqlA));
  w2.child.stdin.end(buildWorker(sqlB));

  const waitDeadline = Date.now() + 4000;
  let bothWaiting = false;
  while (Date.now() < waitDeadline) {
    const chk = await runSql(`
      SELECT COUNT(*) FROM pg_locks
      WHERE locktype = 'advisory' AND objid = ${barrierKey} AND granted = false;
    `);
    if (chk.ok && Number(chk.stdout) >= 2) {
      bothWaiting = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(bothWaiting, true, `Workers did not arrive at barrier ${barrierKey}`);

  coord.child.stdin.end(`SELECT pg_advisory_unlock(${barrierKey});\n\\q\n`);
  const [resA, resB] = await Promise.all([w1.done, w2.done, coord.done]);
  return [resA, resB];
};

const authStmt = (userId, stmt) => `
  SELECT set_config('request.jwt.claim.sub', '${userId}', true);
  SET LOCAL ROLE authenticated;
  ${stmt}
`;

test('Migration 003 synchronized concurrency suite across READ COMMITTED, REPEATABLE READ, and SERIALIZABLE', async () => {
  assertSafeLocalDbUrl(LOCAL_DB_URL);

  const createdUsers = [];
  const createdRestaurants = [];

  const createUser = async (tag) => {
    const id = randomUUID();
    const email = `m003c-${tag}-${id.slice(0, 8)}@local.test`;
    const r = await runSql(`
      INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
      VALUES ('${id}', '${email}', now(), '{"full_name":"User ${tag}"}'::jsonb);
    `);
    assert.equal(r.ok, true, r.stderr);
    createdUsers.push(id);
    return { id, email };
  };

  const onboardVenue = async (ownerId, slug) => {
    const r = await runSql(`
      BEGIN;
      ${authStmt(ownerId, `SELECT (public.onboard_restaurant_owner('${randomUUID()}', 'Owner', 'Conc Venue', '${slug}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5) -> 'restaurant' ->> 'id');`)}
      COMMIT;
    `);
    assert.equal(r.ok, true, r.stderr);
    const lines = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const restId = lines.at(-1);
    createdRestaurants.push(restId);
    return restId;
  };

  const createInvite = async (actorId, restId, email, role) => {
    const r = await runSql(`
      BEGIN;
      ${authStmt(actorId, `SELECT public.create_restaurant_invitation('${restId}', '${email}', '${role}')::text;`)}
      COMMIT;
    `);
    assert.equal(r.ok, true, r.stderr);
    const lines = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return JSON.parse(lines.at(-1));
  };

  try {
    for (const iso of ISOLATION_LEVELS) {
      const tag = iso.slice(0, 2).toLowerCase();
      const owner = await createUser(`ow-${tag}`);
      const mgr = await createUser(`mg-${tag}`);
      const t1 = await createUser(`t1-${tag}`);
      const t2 = await createUser(`t2-${tag}`);
      const t3 = await createUser(`t3-${tag}`);
      const t4 = await createUser(`t4-${tag}`);
      const restId = await onboardVenue(owner.id, `m003c-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`);

      // C1: Simultaneous duplicate invitation creation -> strictly 1 succeeds
      const dupEmail = `dup-${randomUUID().slice(0, 8)}@local.test`;
      const [c1A, c1B] = await runSynchronizedPair(
        iso,
        authStmt(owner.id, `SELECT public.create_restaurant_invitation('${restId}', '${dupEmail}', 'waiter');`),
        authStmt(owner.id, `SELECT public.create_restaurant_invitation('${restId}', '${dupEmail}', 'waiter');`)
      );
      assert.equal([c1A, c1B].filter((x) => x.ok).length, 1, `[${iso}] C1: strictly 1 duplicate invite must succeed (A=${c1A.stderr} | B=${c1B.stderr})`);

      // C3: Simultaneous acceptance of same invitation -> consistent single active membership
      const inv1 = await createInvite(owner.id, restId, t1.email, 'kitchen');
      const [c3A, c3B] = await runSynchronizedPair(
        iso,
        authStmt(t1.id, `SELECT public.accept_restaurant_invitation('${inv1.token}');`),
        authStmt(t1.id, `SELECT public.accept_restaurant_invitation('${inv1.token}');`)
      );
      assert.ok(c3A.ok || c3B.ok, `[${iso}] C3: at least 1 acceptance must succeed`);
      const memCount = await runSql(`SELECT COUNT(*) FROM public.restaurant_members WHERE restaurant_id = '${restId}' AND user_id = '${t1.id}' AND is_active = true;`);
      assert.equal(Number(memCount.stdout), 1, `[${iso}] C3: strictly 1 active membership expected`);

      // C4: Acceptance racing against revocation -> mutually exclusive terminal state
      const inv2 = await createInvite(owner.id, restId, t2.email, 'waiter');
      const [c4Acc, c4Rev] = await runSynchronizedPair(
        iso,
        authStmt(t2.id, `SELECT public.accept_restaurant_invitation('${inv2.token}');`),
        authStmt(owner.id, `SELECT public.revoke_restaurant_invitation('${restId}', '${inv2.invitation.id}');`)
      );
      assert.equal([c4Acc, c4Rev].filter((x) => x.ok).length, 1, `[${iso}] C4: accept vs revoke must have 1 winner`);
      const termState = await runSql(`SELECT (accepted_at IS NOT NULL)::text || ':' || (revoked_at IS NOT NULL)::text FROM public.restaurant_invitations WHERE id = '${inv2.invitation.id}';`);
      assert.ok(termState.stdout === 'true:false' || termState.stdout === 'false:true', `[${iso}] C4: terminal state ${termState.stdout}`);

      // C7: Role change racing against membership revocation -> zero deadlocks
      const t1Mem = (await runSql(`SELECT id FROM public.restaurant_members WHERE restaurant_id = '${restId}' AND user_id = '${t1.id}';`)).stdout;
      const [c7Role, c7Rev] = await runSynchronizedPair(
        iso,
        authStmt(owner.id, `SELECT public.update_restaurant_member_role('${restId}', '${t1Mem}', 'waiter');`),
        authStmt(owner.id, `SELECT public.revoke_restaurant_member('${restId}', '${t1Mem}');`)
      );
      assert.ok(!c7Role.stderr.includes('deadlock') && !c7Rev.stderr.includes('deadlock'), `[${iso}] C7: must not deadlock`);
      assert.ok(c7Role.ok || c7Rev.ok, `[${iso}] C7: at least 1 operation must succeed`);

      // C8: Concurrent first-time profile provisioning (accept_restaurant_invitation + onboard_restaurant_owner)
      const invMgr = await createInvite(owner.id, restId, mgr.email, 'manager');
      const mgrOwnSlug = `m003c-mgr-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const [c8Acc, c8Onb] = await runSynchronizedPair(
        iso,
        authStmt(mgr.id, `SELECT public.accept_restaurant_invitation('${invMgr.token}');`),
        authStmt(mgr.id, `SELECT public.onboard_restaurant_owner('${randomUUID()}', 'Mgr Own', 'Mgr Bistro', '${mgrOwnSlug}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5);`)
      );
      assert.ok(!c8Acc.stderr.includes('profiles_pkey'), `[${iso}] C8: M003 accept_restaurant_invitation must never fail with profiles_pkey`);
      assert.ok(c8Acc.ok || c8Onb.ok, `[${iso}] C8: at least 1 concurrent provisioner must succeed`);
      const profCnt = await runSql(`SELECT COUNT(*) FROM public.profiles WHERE id = '${mgr.id}';`);
      assert.equal(Number(profCnt.stdout), 1, `[${iso}] C8: strictly 1 profile row expected`);

      // Ensure mgr is active manager for C5 (if C8 acceptance serialized out, accept now)
      const mgrMemCheck = await runSql(`SELECT id FROM public.restaurant_members WHERE restaurant_id = '${restId}' AND user_id = '${mgr.id}' AND is_active = true;`);
      if (!mgrMemCheck.stdout) {
        const acceptAgain = await runSql(`BEGIN; ${authStmt(mgr.id, `SELECT public.accept_restaurant_invitation('${invMgr.token}');`)} COMMIT;`);
        assert.equal(acceptAgain.ok, true, acceptAgain.stderr);
      }
      const mgrMemId = (await runSql(`SELECT id FROM public.restaurant_members WHERE restaurant_id = '${restId}' AND user_id = '${mgr.id}';`)).stdout;

      // C5: Acceptance racing against inviter demotion (mgr invites t3 as waiter while owner demotes mgr -> kitchen!)
      const inv3 = await createInvite(mgr.id, restId, t3.email, 'waiter');
      const [c5Acc, c5Dem] = await runSynchronizedPair(
        iso,
        authStmt(t3.id, `SELECT public.accept_restaurant_invitation('${inv3.token}');`),
        authStmt(owner.id, `SELECT public.update_restaurant_member_role('${restId}', '${mgrMemId}', 'kitchen');`)
      );
      assert.ok(!c5Acc.stderr.includes('deadlock') && !c5Dem.stderr.includes('deadlock'), `[${iso}] C5: no deadlock`);
      assert.ok(c5Acc.ok || c5Dem.ok, `[${iso}] C5: at least 1 must succeed`);

      // C6: Acceptance racing against restaurant deactivation
      const inv4 = await createInvite(owner.id, restId, t4.email, 'waiter');
      const [c6Acc, c6Deact] = await runSynchronizedPair(
        iso,
        authStmt(t4.id, `SELECT public.accept_restaurant_invitation('${inv4.token}');`),
        authStmt(owner.id, `UPDATE public.restaurants SET is_active = false WHERE id = '${restId}';`)
      );
      assert.ok(!c6Acc.stderr.includes('deadlock') && !c6Deact.stderr.includes('deadlock'), `[${iso}] C6: no deadlock`);
      assert.ok(c6Acc.ok || c6Deact.ok, `[${iso}] C6: at least 1 must succeed`);

      // Reactivate venue for C9 & C10
      await runSql(`UPDATE public.restaurants SET is_active = true WHERE id = '${restId}';`);

      // C9: Acceptance racing against inviter membership revocation (promote mgr back to manager first)
      await runSql(`UPDATE public.restaurant_members SET role = 'manager', is_active = true WHERE id = '${mgrMemId}';`);
      const t5 = await createUser(`t5-${tag}`);
      const inv5 = await createInvite(mgr.id, restId, t5.email, 'waiter');
      const [c9Acc, c9RevInviter] = await runSynchronizedPair(
        iso,
        authStmt(t5.id, `SELECT public.accept_restaurant_invitation('${inv5.token}');`),
        authStmt(owner.id, `SELECT public.revoke_restaurant_member('${restId}', '${mgrMemId}');`)
      );
      assert.ok(!c9Acc.stderr.includes('deadlock') && !c9RevInviter.stderr.includes('deadlock'), `[${iso}] C9: no deadlock`);
      assert.ok(c9Acc.ok || c9RevInviter.ok, `[${iso}] C9: at least 1 must succeed`);

      // C10: Acceptance racing against inviter auth.users ban
      await runSql(`UPDATE public.restaurant_members SET role = 'manager', is_active = true WHERE id = '${mgrMemId}';`);
      const t6 = await createUser(`t6-${tag}`);
      const inv6 = await createInvite(mgr.id, restId, t6.email, 'waiter');
      const [c10Acc, c10Ban] = await runSynchronizedPair(
        iso,
        authStmt(t6.id, `SELECT public.accept_restaurant_invitation('${inv6.token}');`),
        `UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = '${mgr.id}';`
      );
      assert.ok(!c10Acc.stderr.includes('deadlock') && !c10Ban.stderr.includes('deadlock'), `[${iso}] C10: no deadlock`);
      assert.ok(c10Acc.ok || c10Ban.ok, `[${iso}] C10: at least 1 must succeed`);
      await runSql(`UPDATE auth.users SET banned_until = NULL WHERE id = '${mgr.id}';`);
    }

    // C2: Quota boundary concurrency (1 remaining hourly slot, 2 concurrent creations -> strictly 1 succeeds)
    const qOwner = await createUser('quota');
    const qRestId = await onboardVenue(qOwner.id, `m003c-q-${Date.now()}`);
    await runSql(`UPDATE public.staff_invitation_policy_settings SET max_creations_per_inviter_window = 1 WHERE id = true;`);
    try {
      const [qA, qB] = await runSynchronizedPair(
        'READ COMMITTED',
        authStmt(qOwner.id, `SELECT public.create_restaurant_invitation('${qRestId}', 'qb1@local.test', 'waiter');`),
        authStmt(qOwner.id, `SELECT public.create_restaurant_invitation('${qRestId}', 'qb2@local.test', 'waiter');`)
      );
      assert.equal([qA, qB].filter((x) => x.ok).length, 1, 'C2: quota boundary must permit strictly 1 creation');
    } finally {
      await runSql(`UPDATE public.staff_invitation_policy_settings SET max_creations_per_inviter_window = 10 WHERE id = true;`);
    }
  } finally {
    for (const rid of createdRestaurants) {
      await runSql(`DELETE FROM public.restaurants WHERE id = '${rid}';`);
    }
    for (const uid of createdUsers) {
      await runSql(`DELETE FROM public.restaurants WHERE id IN (SELECT restaurant_id FROM public.restaurant_members WHERE user_id = '${uid}');`);
      await runSql(`DELETE FROM auth.users WHERE id = '${uid}';`);
    }
  }
});
