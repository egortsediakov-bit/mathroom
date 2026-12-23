# Group lesson pilot: scoped data safety check (2026-12-23)

This is a read-only, encrypted **data-only** backup of 11 public tables
relevant to the group-lesson pilot. It is not a full PostgreSQL backup,
does not include schema/roles/policies/auth.users, Storage, or guaranteed
transactional consistency. Do **not** rely on it as the sole rollback
mechanism for production migrations.

## Live verification
- Project: Mathroom (Supabase Free).
- Isolated Edge Function: `group-preflight-backup`; manual invocation only,
  using the existing secret-protected backup API pattern.
- No changes to the existing daily cron job or `drive-backup` function.
- The encrypted scoped export was uploaded to the configured private Drive
  folder, downloaded again, decrypted in the Edge Function, SHA-256 verified,
  and checked for expected table counts.
- `public.backup_runs` shows `status=success` and
  `phase=scoped_group_preflight_verified` at 2026-12-23 10:04 UTC.
- The scoped verification does **NOT** make the older daily backups
  (`phase is null`/`running`) valid, and is not suitable for a general restore.

## Old daily backup diagnosis
- Old `drive-backup` accumulates all rows from all selected tables in RAM
  before creating a single encrypted JSON/gzip archive.
- `exercises` and `shared_materials` account for roughly 98 MB of total
  PostgreSQL relation size combined; actual serialized payload size may differ.
- In the most recent unfinished runs, Drive folder is created but no DB file
  is recorded. Memory limits/time limits are a plausible cause, not a proven one.
- Backup jobs' cron invocation is successful, but that only establishes
  acceptance, **not completion**.
- A long-term backup implementation should support paginated tables,
  resumable checkpoints, per-chunk encryption/verification and eventual
  restore testing. A full disaster-recovery strategy must include schema,
  security configuration, auth, and Storage.

## Production rollout gate
Do not apply group SQL migrations to production until a recent full,
recoverable backup and rollback test is available, or until a separately
approved, explicitly risk-accepted alternative exists. Even purely additive
migrations can introduce disruptive RLS policies and triggers.

## Verify status (read only)
```sql
select started_at,finished_at,status,phase,
       database_file_id is not null as encrypted_archive,
       manifest_file_id is not null as verification_manifest
from public.backup_runs
where phase like 'scoped_group_preflight%'
order by started_at desc;
```

Secrets and Drive file IDs must never be committed into GitHub.
