# Pilot LiveKit on the existing Mathroom domain (no staging website)

Status: compatible group pilot prepared on the standalone `feature/group-pilot-fast-v113` branch. Live Mathroom site and production group tables remain unchanged; read-only safety preflight and an isolated backup function were previously performed separately.

## Deployment idea
The real Mathroom URL remains unchanged. To reduce risk to existing
one-on-one lessons, the LiveKit group-video UI is only mounted when the
viewer visits Mathroom with the opt-in URL parameter:
`group_video_pilot=1`.

Teacher opens the real site with `?group_video_pilot=1`.
Invited pupils use their usual personal URL with
`&group_video_pilot=1`. Every participant still has to be authenticated
and invited to the correct group lesson.

This query parameter is NOT authorization. The deployed Supabase Edge
Function independently authorizes teacher or student, checks group
membership and status, and now additionally requires the lesson UUID
in the protected server-only `LIVEKIT_PILOT_LESSON_IDS` allowlist.
Without this environment variable or with an empty list, no group
media tokens are issued.

## Order to enable on the existing Mathroom (NOT performed)
1. Back up the current Supabase database and record the main GitHub commit.
2. Validate and apply ONLY the two independent group SQL migrations
   (v108 lesson participants; v109 persistent groups) on a disposable DB
   FIRST, checking RLS and rollback. CRM migration v110 and CRM sync are
   deliberately excluded from this first pilot. Apply to production only
   after a verified recoverable backup and explicit release approval.
3. Install LiveKit on the existing Selectel host without Docker and
   without restarting/replacing coturn. Keep existing TURN ports intact.
4. Configure `rtc.udp_port: 7882`, `rtc.tcp_port: 7881`, and the
   LiveKit HTTP signaling API bound to a private 7880 endpoint.
   Plan trusted TLS/WSS through a reverse proxy on a separate port,
   e.g. `wss://video.kotomatika.ru:8443`, since 443 TCP is used by coturn.
   Add a DNS record, cert, UFW and Selectel firewall access and verify
   external ICE connectivity. Do NOT expose 7880 publicly.
5. Put `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`,
   `LIVEKIT_PILOT_LESSON_IDS` into Supabase **server-only secrets**.
   Use actual lesson UUIDs, never student tokens or secret keys in GitHub.
6. Deploy the `group-video-token` Edge Function with JWT verification
   enabled and verify CORS for the actual Mathroom live origin.
7. Only after a code/RLS audit merge and deploy the group features to
   the live Mathroom site. The client opt-in gate means other visitors
   will not see the new media panel.
8. Test with 1 teacher + 4 invited pupils on five different devices,
   then verify the 1+7 limit and ordinary individual calls.
9. If problems appear: remove/empty the `LIVEKIT_PILOT_LESSON_IDS`
   secret, stop only LiveKit, and roll back the frontend to the
   recorded commit if necessary. Leave coturn untouched.

## Important limits
- A test group uses real production Supabase data; use dedicated test
  teacher/pupil accounts, do not overwrite real student material.
- All pending group migrations and Edge functions MUST be verified before
  production use. They have not yet been executed against Supabase here.
- The original WebRTC one-to-one call is unchanged for individual lessons.
- Realtime membership revocation after group removal must be tested;
  a minted LiveKit token may remain valid for up to 2 minutes.
- Certificate and WSS endpoint must be trusted by browsers. An IP-only
  HTTP/WS setup is not acceptable for internet HTTPS lessons.
- The LiveKit room's maxParticipants is 8; confirm SFU CPU/network load.

## Production Supabase read-only preflight (2026-12-22)
- Connected project: Mathroom (Supabase Free plan, PostgreSQL 17).
- Group migration tables and the `group-video-token` Edge Function are not deployed.
- Existing teacher identities are linked to auth users (4 of 4).
- `public.board_pages.lesson_id` already exists. The lessons trigger
  `trg_create_initial_lesson_board_page` creates an initial lesson-scoped
  board page; preserve its behavior and verify group guest RLS against it.
- `realtime.messages` has RLS enabled, and `realtime.topic()` exists.
- v108 group capacity trigger contained broken `AS $` delimiter; fixed to
  `AS $group_capacity_guard$` in the draft branch.
- A custom `drive-backup` mechanism has recent records stuck in `running`
  with no finished time or recorded DB file. Latest `success` record is
  2026-11-24. This is NOT a confirmed current usable rollback backup.
- The organization is on Supabase Free, so daily managed backups cannot
  be assumed. Before any production migration, obtain and verify a fresh
  external logical backup (and a restoration plan). DO NOT rely on
  `public.backup_runs` alone.
- PR #16 is still a draft and was reported not mergeable; resolve conflicts
  and review its 19 changed files before any production site release.
- NO production schema, edge functions, secrets, or live frontend were
  changed during this read-only preflight.


## Group pilot preflight update (2026-12-23)
- Mathroom `main` is now version 108.0 fast-entry (teacher refresh ~2-3 s, user-confirmed).
- Group PR #16 is still separate, experimental and unmerged.
- Read-only production metadata confirms `lesson_participants`, `mathroom_groups`
  and `mathroom_group_members` do not yet exist; `group-video-token` is not deployed.
- Existing `lessons` recurrence/status/duration fields needed by v109 exist;
  `students.active/grade/teacher_id` and `board_pages.lesson_id` exist.
- `cron.job` executes every day; SQL scheduling succeeds, but this proves only
  that an HTTP request was queued. The Edge Function creates a Google Drive
  folder for each run, then never records a database file or completion
  (daily since 2026-11-25). Last marked successful database backup is 2026-11-24.
- The deployed `drive-backup` implementation accumulates all records from
  40+ tables, serializes and compresses one large JSON payload before uploading.
  Worker timeout/resource exhaustion is plausible but not yet proven.
  **Do not represent daily backup jobs as recoverable snapshots.**
- For a safe production group migration, independently create a verified
  PostgreSQL logical backup (at minimum all of `public`) using pg_dump/pg_restore,
  store the copy securely, and test restore in an isolated database.
  Supabase Free has no automatic managed daily database backups.
- Previous `drive-backup` also contains automatic cleanup of unreferenced
  board media after its backup; do NOT manually invoke it until its data
  completeness and deletion conditions are reviewed.
- No production database migrations, Edge functions, or LiveKit secrets were
  changed in this preflight. Existing one-to-one lessons remain untouched.

## Fast-entry compatibility refresh (2026-12-23)
- Integrated the group UI into existing Mathroom fast-entry v108 and kept all static modules deferred.
- Initial dashboard avoids querying group tables; they are fetched with the full teacher workspace when needed.
- Removed mandatory `mathroom_group_slots` query: first pilot needs only v108 + v109, not CRM v110.
- Added explicit authenticated Data API grants and privilege revocations for privileged group trigger functions.
- Branch-only smoke tests check code syntax, resource paths, boot performance guardrails, and server-side video pilot allowlist.
- Group media and schema **not yet tested end to end**; pilot lesson IDs and secrets are not yet provisioned.
