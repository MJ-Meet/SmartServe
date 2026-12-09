# SmartServe — Stage 4B Isolated Database Security & Concurrency Tests

These tests validate `supabase/migrations/20261209095000_init_core_schema.sql` against an **isolated local PostgreSQL 17 / Supabase CLI database instance**.

> **CRITICAL SAFETY RULE:** Never run these scripts against a production database or the shared hosted Supabase project (`amwjxkvvnraoynzkyfta`).

---

## Included Test Suites

1. **`supabase/verification/001_post_migration_audit.sql`**
   Read-only catalog audit verifying:
   - All 15 exact function signatures (`to_regprocedure()`), `postgres` ownership, `SECURITY DEFINER`/`INVOKER` flags, empty `search_path`, `PUBLIC` (`aclexplode`), `anon`, and `authenticated` `EXECUTE` privileges.
   - Zero stray `SECURITY DEFINER` functions or unexpected overloads in `public`.
   - RLS enabled on all 3 core tables (`restaurants`, `profiles`, `restaurant_members`).
   - All 7 expected RLS policies (commands, roles, permissive) and zero unexpected policies.
   - Table-level & column-level least-privilege grants (confirming `restaurant_members` `INSERT` is restricted to `restaurant_id, user_id, role, is_active` and excludes `id, created_at, updated_at`).
   - All 8 expected triggers (including `AFTER UPDATE OR DELETE` on `trg_30_restaurant_members_last_owner`) with `tgenabled = 'O'`.
   - Core PKs, FKs (`ON DELETE CASCADE`), uniqueness constraints, and partial indexes.

2. **`supabase/tests/001_security_and_rls.sql`**
   Transactional (`BEGIN; ... ROLLBACK;`) SQL security suite testing:
   - Anonymous (`anon`) denial across all tables & RPCs.
   - Unconfirmed, banned, and deactivated account onboarding denial.
   - Atomic onboarding success, duplicate slug `23505`, and atomic rollback without orphaned profiles.
   - Column-level `INSERT`/`UPDATE` privilege denial on system-managed fields (`id`, `created_at`, `updated_at`, `profiles.is_active`).
   - Owner & manager role hierarchy, manager privilege escalation denial, direct self-update denial.
   - Kitchen/waiter privacy (`profiles.phone` hidden; non-PII `get_restaurant_coworkers()` allowed).
   - Cross-restaurant isolation and elimination of restaurant existence oracles in `leave_restaurant()`.
   - Single-row AND multi-row last-active-owner enforcement across active and inactive restaurants.
   - Profile deactivation and `auth.users` cascade deletion protection while active memberships exist.
   - Clean administrative restaurant deletion cascade.

3. **`supabase/tests/001_concurrency.test.mjs`**
   Multi-connection Node.js `node:test` + `psql` runner testing true parallel database sessions under both `READ COMMITTED` and `REPEATABLE READ`:
   - `C1`/`C2`: Concurrent dual-owner `leave_restaurant()` (`READ COMMITTED` and `REPEATABLE READ`).
   - `C3`: Concurrent direct owner demotion vs `leave_restaurant()`.
   - `C4`/`C5`: Concurrent profile deactivation vs staff appointment (`READ COMMITTED` and `REPEATABLE READ`).
   - `C6`: Concurrent admin `DELETE FROM public.restaurants` vs `leave_restaurant()`.

   Includes a mandatory startup guard refusing any `LOCAL_DATABASE_URL` that does not target `localhost` / `127.0.0.1` / `::1` or mentions `.supabase.co`, `.supabase.com`, or `amwjxkvvnraoynzkyfta`.

---

## Stage 4B Execution Procedure (Requires Separate Stage 4B Approval)

1. Start an isolated local Supabase stack (Docker Desktop required):
   ```bash
   npx --yes supabase@3.5.0 start
   ```
   (Verify `supabase/migrations/20261209095000_init_core_schema.sql` applies cleanly in a single transaction.)

2. Export the local loopback PostgreSQL URL printed by `supabase status` (typically port `54322`):
   ```powershell
   $env:LOCAL_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
   ```

3. Run the read-only catalog audit (every check row must report `PASS`; stray/overload queries must return `0` rows):
   ```powershell
   psql $env:LOCAL_DATABASE_URL -v ON_ERROR_STOP=1 -f supabase/verification/001_post_migration_audit.sql
   ```

4. Run the transactional security & RLS suite:
   ```powershell
   psql $env:LOCAL_DATABASE_URL -v ON_ERROR_STOP=1 -f supabase/tests/001_security_and_rls.sql
   ```

5. Run the multi-connection concurrency suite:
   ```powershell
   node --test supabase/tests/001_concurrency.test.mjs
   ```

6. Test migration rollback safety on an induced failure (e.g., against a disposable local test database where the pre-commit assertion fails, confirming zero partial tables/functions/migration-history rows remain).
