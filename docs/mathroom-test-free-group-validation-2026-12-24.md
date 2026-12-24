# Mathroom Test: free SQL/RLS group-lesson validation

Date: 2026-12-24
Test project: `Mathroom Test` (`tygiytxuamezasezimpd`)
Production project: `Mathroom` (`zuemhjhcgxzjivxvucbp`)

## Environment

The **new separate Supabase Free project** costs $0/month as quoted by the Supabase connector; no paid preview branch was created. Its Postgres version is 17.12. We created a minimal **synthetic test-only schema** matching the relevant existing production table columns and representative existing RLS policies. **No production data or accounts were copied.**

Successfully applied in the test project:

- `mathroom_group_test_minimal_baseline` — test-only schema (not the whole production schema).
- `group_lessons_v108_test` — original group lesson draft.
- `persistent_learning_groups_v109_test` — original permanent group draft.
- `test_harden_explicit_function_grants` — corrected SQL EXECUTE privileges.
- `test_group_list_disables_inactive_student` — tightened student-safe group lesson RPC.

Both group draft migrations compiled and applied successfully **after correcting two invalid PL/pgSQL dollar-quote terminators in v109 on the GitHub branch before the first test**. Permission/RPC changes are incorporated into current v108 and v109 GitHub sources.

## Synthetic transaction-only tests (PASS)

All scenarios executed against test Postgres with `set local role authenticated` and synthetic JWT subject claims via `request.jwt.claim.sub`. A `ROLLBACK` closed every test transaction:

1. Teacher creates a seven-student permanent group.
2. Teacher creates a group lesson from the roster: one primary pupil + six invited `lesson_participants`.
3. Both the direct eighth-member insert and the eight-member group RPC are rejected.
4. Members with a different grade and belonging to another teacher are rejected.
5. The single-student group + immediate lesson start works.
6. Invited student can read their group's lesson board and `lesson_live_state`, but cannot read primary pupil's private board or entire `lessons` rows.
7. Invited student receives only curated group lesson fields via `mathroom_my_group_lessons()`; private notes/homework plan are not exposed.
8. Uninvited student cannot see group board or group lesson RPC result.
9. Deactivating an invited student revokes their group board and group-list RPC access.
10. A different teacher cannot list, edit, or start lessons for another teacher's group.
11. Supabase default direct `EXECUTE` grants on privileged trigger functions are removed from `anon` and `authenticated`; intended group RPCs are callable only by `authenticated`.
12. RLS is enabled on `lessons`, `lesson_participants`, `mathroom_groups`, `mathroom_group_members` and `board_pages`.

After all tests, verified that tables `teachers`, `students`, `lessons`, `mathroom_groups`, and `lesson_participants` contain **zero synthetic rows**.

## Bugs discovered and corrected only in the GitHub test branch

- Supabase explicitly grants `EXECUTE` on new functions to `anon` / `authenticated` by default, so `REVOKE ... FROM PUBLIC` alone was not sufficient. v108 and v109 now revoke from `PUBLIC, anon, authenticated`, then intentionally grant access to approved `authenticated` RPCs.
- `mathroom_my_group_lessons()` previously returned lessons to deactivated invitees. v108 now requires the current session's student to be `active=true` and to belong to the lesson teacher. Tests initially failed and then passed after this correction.

## What has **not** been proven

- This is not a full cloned production database; old triggers, extra tables, full production RLS, realtime edge cases, and production-auth behavior are not entirely simulated.
- No browser end-to-end testing, video over ICE/UDP, real camera/microphone test, or cross-device realtime convergence has happened.
- The production database schema has **not** been migrated, and the production frontend main branch has **not** been changed.
- No complete recoverable PostgreSQL/Auth/Storage backup exists yet. The earlier encrypted scoped 11-table Drive export is not a replacement.
- LiveKit server API connection and create/list/delete eight-person room were previously verified separately; those checks are not a full media test.

## Next release gates

1. Full backup (including schema/roles/auth/storage strategy), plus a real isolated restore rehearsal and rollback plan.
2. Validate updated two migration files on a fresh isolated database matching full production schema.
3. Confirm LiveKit network/media/permissions on real devices, with isolated pilot identities and a server-side lesson allowlist.
4. Inspect classroom RLS/Realtime behavior and preservation of fast-entry and individual 1:1 calls.
5. Only then deliberately merge/release the group pilot. Leave production feature flags off until the explicit pilot rollout.
