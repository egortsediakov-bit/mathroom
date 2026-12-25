# Mathroom v4 chunked backup — pilot only (2026-12-24)

## Status
- New isolated Edge Function: `drive-backup-chunks-v4`, `verify_jwt=false` **but requires the existing secret-protected server-only header** `x-backup-secret`.
- Old scheduled `drive-backup` and its cron job #2 have not been disabled or changed.
- No lesson, teacher, pupil, video or CRM tables are modified. Only `public.backup_runs` is used for progress bookkeeping.
- A four-table smoke run completed successfully on 2026-12-24: four individually encrypted pages, 245 rows, Drive download-and-decrypt verification of each page, verified encrypted manifest and `backup_runs.status=success` with `phase=v4_public_data_parts_verified`.
- No unauthenticated access: a POST request without the shared server-side secret returned HTTP 403.
- An independent full-mode **application-data export** was started, covering 56 public tables (only `backup_runs` and `backup_storage_items` are intentionally omitted as backup bookkeeping). One verified page from `exercises` was processed before automatic steps began.
- A bounded, separate pg_cron job #7, `mathroom-v4-full-export-progress`, runs every minute **only while** a `v4:full:%` run is active and less than 12 hours old. It reuses the already configured cron job #2 secret header dynamically (the secret itself is not copied into GitHub or the new job SQL). It does no network request when no eligible run exists.
- Job #7 must be reviewed/removed after the export is complete, and must not be treated as a permanent, monitored daily backup service.

## Inspect without exposing data or secrets
```sql
select started_at,finished_at,status,phase,tables_count,rows_count,iteration,
       manifest_file_id is not null as manifest_present,
       last_progress_at,error
from public.backup_runs
where phase like 'v4:%' or phase='v4_public_data_parts_verified'
order by started_at desc limit 10;

select jobid,jobname,schedule,active
from cron.job
where jobid in (2,7);
```

## Stop automatic steps
```sql
select cron.unschedule('mathroom-v4-full-export-progress');
```

This only stops **future** scheduled steps; it does not delete already encrypted files or application records. Do not remove old daily backup job #2 until its replacement has been fully validated and a successful recoverability rehearsal has been completed.

## Crypto and checkpoint format
- Each page is sorted by the table's primary key and read in increments of at most 150 rows.
- JSON is gzip-compressed, then AES-256-GCM encrypted with the existing `BACKUP_ENCRYPTION_KEY_B64`; per-page random IV.
- File header `MATHCHNK4`, then 12-byte IV and ciphertext with authentication tag.
- Each uploaded page is **downloaded, decrypted and SHA-256 verified** before updating the run's `phase` and `rows_count`. This is a byte-level archive check, not an actual database restoration.
- A crash before checkpoint update can reuse the already uploaded page if its checksum matches; changed source data at the same offset causes a safe error instead of silently substituting different data.
- Encrypted final manifest lists Drive part IDs, counts, source tables and checksums, and is verified before `status=success`.

## Important limitations — NOT a full backup
1. Data export is **not transactionally consistent** across tables or pages; active writes can shift offset pagination, introducing duplicates or omissions.
2. **No SQL schema/DDL, indexes, triggers, RLS/grants, PostgreSQL roles, Supabase Auth users, Storage objects, or full restore procedure.** No proven disaster recovery from this mechanism.
3. Though a scope-specific DB data manifest is saved in `backup_runs.database_file_id`, it is **not a single pg_dump archive**.
4. Production group migrations must remain blocked until a complete restorable backup (e.g. `pg_dump` plus Auth/Storage inventory), actual restore test and rollback plan are available.
5. The existing Storage archival index has 42 current objects with previously recorded encrypted archive IDs; metadata comparisons should use millisecond precision, as the deployed JavaScript does via `Date.getTime()`. Metadata equivalence **does not prove** the files are currently downloadable/decryptable.

## Follow-up validation
- Confirm completion of all 56 tables, not merely an HTTP 202 response or a still-running job.
- Check every Drive part and restore representative rows into a dedicated scratch database with fake data first.
- Add a separately tested Storage-object verification/backup strategy and a complete schema/Auth export.
- Once full recoverability is established, decide whether to promote this to the daily cron and disable the obsolete backup.

## Independent Storage archive read-back checks (2026-12-24)

- Deployed a separate **read-only**, `x-backup-secret` protected Edge Function `storage-archive-verify-v1`, source in `supabase/functions/storage-archive-verify-v1/index.ts`.
- This function reads an existing `backup_storage_items` entry, downloads the current original from Supabase Storage, downloads the historic encrypted file from private Google Drive, decrypts `MATHASST1` AES-256-GCM bytes, and compares SHA-256 and exact length. It returns **only booleans/byte count**, no PII, filenames, file IDs or raw data.
- **8 individual file checks passed with HTTP 200**: 4 from `board-assets` and 4 from `textbooks` (among them a 2.2 MB PDF). The original contents equal the decrypted historic archived contents.
- Inventory shows **42 current Storage objects**, 6 in `board-assets` and 36 in `textbooks` (about 353 MB in textbooks); their previous archive-index rows are present. Historic `backup_storage_items` includes many older no-longer-current assets; do not treat all index rows as current.
- The current probe intentionally caps files at 8 MiB to avoid exhausting the Free Edge Function memory quota. **Larger PDFs and all other objects remain unverified**. Do not equate 8 verified files with complete Storage recovery.
- No changes were made to Storage objects, Drive files, or application tables by this integrity check.

## Verified current Storage archive index — 2026-12-24

A new isolated, secret-protected function `storage-archive-index-v1` created an **encrypted current-Storage manifest** in private Google Drive. Verified its own complete read-back and SHA-256 integrity. The production database recorded `backup_runs.status=success,phase=storage_manifest_v1_verified,assets_total=42,manifest_file_id IS NOT NULL`.

- **42 of 42 current Storage objects** (both `board-assets` and `textbooks`) matched the existing backup index rows by timestamp (to the millisecond), size, SHA-256 reference and non-empty Drive archive ID.
- **42 of 42 corresponding Drive archive files were found** and each had the size expected for legacy AES-256-GCM encrypted raw bytes (`MATHASST1` prefix + IV + ciphertext/tag). Total active original bytes indexed: **370,881,757 bytes**.
- A separate verifier `storage-archive-verify-v1` cryptographically checked **eight** individual current files (4 board assets and 4 textbook files) by downloading the current original and encrypted archived object and confirming decrypted SHA-256 and exact bytes/size. All eight HTTP 200.
- **This does not prove all 42 encrypted archives can be decrypted or that they can be restored in the correct Auth/schema context.** The 34 remaining files have only metadata/size validation. The 8 MiB read-back probe intentionally does not download the largest PDFs.
- Index-manifest rows contain private file paths/Drive IDs and must remain encrypted. No such content is committed to this GitHub branch.
- The manifest contains **only existing archives**; no Storage files were deleted, uploaded, replaced or rewritten.

The primary `v4:full` *database data* export is separate and is not deemed successful until its own completed run and verified manifest.

## Confirmed FULL application data export — 2026-12-25

At `2026-12-25 07:25 UTC`, the production Supabase `backup_runs` record for run
`cffae29b-8efe-4e9a-9d5e-b5bd7a604848` was independently checked:

- `status = 'success'`
- `phase = 'v4_public_data_parts_verified'`
- **56 application tables**, **53,470 reported rows**, **371 individually encrypted pages**
- `manifest_file_id IS NOT NULL`; finished `2026-12-24 15:16:04 UTC`.
- All pages were read back, decrypted and SHA-256 verified before their
  checkpoints advanced; encrypted final manifest was independently verified.
- The standalone progress cron `mathroom-v4-full-export-progress` (job #7)
  was **unscheduled immediately after confirmation**:
  `cron.unschedule(...)=true`. A follow-up check showed only job #2 remains
  among #2 and #7. The old daily job #2 was deliberately unchanged, and
  still needs replacement since it fails to finish.
- A 2026-12-25 01:00 UTC `drive-backup` record still shows `running`
  without a completed database file/manifest: this old daily job is NOT
  a successful backup.

**This successful, application-data-only 56-table run is not a
transactionally consistent, restorable pg_dump; group production migration
release remains blocked until a proper PostgreSQL database backup
(including Auth), an isolated restore rehearsal and rollback validation.
The 42-file Storage manifest and 35-account Auth inventory are additional
separate verified artifacts, not substitutes for that restore.**
