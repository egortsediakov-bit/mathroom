# Mathroom backup and recovery gate — 2026-12-24

> **CRITICAL:** This repository is public. Do not commit credentials, user data,
> auth password hashes, encrypted archives, Drive file IDs, or a full decrypted
> database schema snapshot here. Archive files remain in the private Google Drive
> folder configured by the Supabase backup secrets.

## Verified artifacts and scope

| Artifact | Verified status | Limits |
| --- | --- | --- |
| 4-table v4 smoke export | `success`; 245 rows; Drive read-back and SHA-256 | Data-only subset; NOT pg_dump |
| 11-table group preflight | `success`; 305 rows; verified encrypted export | Data-only subset; NOT pg_dump |
| Encrypted catalog snapshot | `schema_catalog_v1_verified`; 58 public tables, 64 functions, 291 constraints, 164 indexes, 126 policies, 21 triggers | Catalog metadata; not executable SQL restore; not managed auth schema |
| Encrypted Auth admin user index | `auth_user_index_v1_verified`; 35 account identities | **No password hashes, sessions, MFA or Auth table backup** |
| Current Storage archive index | `storage_manifest_v1_verified`; 42 files, 370,881,757 source bytes, exact encrypted Drive file sizes | 8 content-level decrypt/SHA checks; remaining 34 only size/existence verified |
| 56-table v4 public data export | `v4:full:...` at last check | **Still running**; confirm `success` and a verified manifest later |

The old `drive-backup` daily cron job has been failing for weeks and is **NOT**
a reliable replacement for a real logical Postgres backup.

## Live cron safety

- Cron #2 `mathroom-daily-backup` has **not** been modified here.
- Cron #7 `mathroom-v4-full-export-progress` was added. It triggers at most
  one 150-row step per minute if the current full-mode run is still active and
  younger than 12 hours. The job does not replace #2.
- Run progress is stored in `backup_runs` but does **not** imply a consistent
  database snapshot; offset pagination may skip/duplicate rows if writers
  modify the tables during the export.
- Once the run has fully completed (or has expired/failed), stop job #7:
  `select cron.unschedule('mathroom-v4-full-export-progress');`
- **Do not declare success** merely because pg_cron reports `succeeded`.
  Verify the matching `backup_runs.status='success'` and actual archive
  restore results.

Read-only monitoring:

```sql
select started_at,finished_at,status,phase,tables_count,rows_count,iteration,
       manifest_file_id is not null as manifest_exists,
       last_progress_at,error
from public.backup_runs
where phase like 'v4:%' or phase='v4_public_data_parts_verified'
order by started_at desc limit 10;
```

## Mandatory production release gates

1. Obtain a genuine, **consistent PostgreSQL logical backup** of `public`
   AND necessary `auth`/custom `storage` schema data/configuration.
   Supabase Free does not supply downloadable platform backups, and the
   supported `supabase db dump` / `pg_dump` workflow requires database
   connection credentials. **Never change the production database password
   automatically**; inspect direct DB clients/cron dependencies before an
   explicitly approved rotation.
2. Capture Supabase Storage **actual object bytes** and bucket configuration,
   not only `storage.objects` metadata. Current private Drive indexed archives
   exist for 42 files, but content has been checked for only 8.
3. Keep the Supabase Auth **database tables/identities/password hashes** intact
   via the supported DB export/restore workflow; the admin API inventory
   is not an Auth backup. Restoration will require review of JWT signing
   keys, auth configuration and provider settings.
4. Rehearse a full restore on the separate `Mathroom Test` project, or
   another isolated, secured environment, under explicit control. Avoid
   copying real children's PII to a weak test environment; carefully assess
   access control and purge strategies. Verify exact row counts, foreign keys,
   RLS, teacher/students login, Storage bytes and one 1:1 lesson.
5. Produce and review a rollback plan for the v108/v109 group migrations.
6. Only after these checks may the group pilot PR #20 be considered for
   explicit production merge and enablement.

## Security of credential backup prototype

A proposed experimental direct credential-hash transfer was **not run**.
Its Edge Function was disabled immediately by redeploying a 410-only,
JWT-verified handler, and its source/SQL were removed from this draft branch.
Use the official PostgreSQL export path for the full Auth tables.

## Known technical proof — isolated group migration

Two group migrations were applied on `Mathroom Test` with a minimal synthetic
schema. Role-based RLS tests validated seven students, invitation guards,
a shared lesson board, outsider/teacher isolation, and disabled students.
These tests do not represent a full production restore.
