# Mathroom CRM group sync + group video (v110–111, experimental)

**Not deployed.** This is draft code for test environments. The live CRM currently has `MATHROOM_ENABLED = false` and the new, separate `MATHROOM_GROUP_SYNC_ENABLED = false`. Do not change these before backend QA.

## What is prepared

- CRM -> Mathroom group importer: verified CRM session, reads only the server-side CRM bootstrap output, never trusts browser-supplied group rosters.
- Stable identity link: `students.crm_student_id` and fallback to exact `students.crm_lead_id` for pupils already imported as trial leads. Matching by name is **not** permitted; possible manual duplicates fail with `manual_student_mapping_required`.
- Group roster is replaced in a single PostgreSQL transaction; max 7 students; no partially created group on error.
- CRM weekday/time slots are mirrored into `mathroom_group_slots` for display, **not automatically materialized as future lessons**.
- CRM-sourced groups are marked in Mathroom and can only be edited in CRM; local groups remain editable in Mathroom.
- Groups already used in old lessons retain their lesson-level participant snapshots.
- CRM admin UI can preview and manually sync one/all groups, and optionally sync automatically after group edits, invitations and schedule changes.
- Group video: eight-seat LiveKit SFU room, authenticated server-only join tokens, camera/mic controls, video tiles, unique stable `teacher:<uuid>` / `student:<uuid>` identities. Second device with the same identity replaces the previous session. No LiveKit secret reaches browser.

## Install sequence (TEST project)

1. Back up Supabase. Run migrations in this order:
   - `supabase/migrations/20261218130000_group_lessons_v108.sql`
   - `supabase/migrations/20261218173000_persistent_learning_groups_v109.sql`
   - `supabase/migrations/20261218190000_crm_group_import_v110.sql`
2. Deploy `supabase/functions/crm-sync-groups/index.ts` with **JWT verification disabled** because it authenticates via CRM's sessionToken verified server-to-server. Keep its explicit allowed-origin list. Example CLI: `supabase functions deploy crm-sync-groups --no-verify-jwt`.
3. Deploy `supabase/functions/group-video-token/index.ts` with normal **JWT verification ON** and a server-side anonymous JWT key configured. Example: `supabase functions deploy group-video-token`.
4. Create a test LiveKit SFU project. Set Edge Function secrets:
   - `LIVEKIT_URL=wss://<your-livekit-host>`
   - `LIVEKIT_API_KEY`
   - `LIVEKIT_API_SECRET`
   - Ensure `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are available in the function environment. Never put API secret in `config.js` or commit it to GitHub.
5. Deploy the Mathroom branch to a **separate test site**. Verify group lessons, roster isolation, 8-seat cap and that one-to-one video is unchanged.
6. Deploy branch `egortsediakov-bit/kotomatika-admin:feature/mathroom-groups-sync-v110` to a **separate test CRM origin**. Its Edge Function allow-list currently permits only `https://admin.kotomatika.ru`: add an explicitly approved test origin to the allow-list before testing from that environment.
7. Only after backend QA, set `MATHROOM_GROUP_SYNC_ENABLED = true` in the CRM branch and re-deploy to the test origin. This flag is separate from the existing disabled trial integration.
8. Test manual sync of one CRM group, then automatic changes, then initial sync of all approved groups.
9. Only after explicit production QA and rollback review merge the draft PRs.

## QA gate: CRM sync

- Invalid/expired CRM session and untrusted origin -> reject without changes.
- One active group with 1–7 members, stable group/student CRM IDs, grade consistency, teacher key from `teachers.crm_teacher_key`.
- Repeated import remains idempotent (no duplicated Mathroom pupils or groups).
- Student imported earlier from CRM trial resolves by `crm_lead_id`, not copied again.
- A manually entered pupil of the same name fails safely until an operator maps identities.
- Pupil in another teacher's cabinet cannot be silently transferred.
- Eighth pupil rejected. CRM already allows broader capacities for historical data; the new UI clamps edits to seven, but server must still reject imported groups containing more than seven.
- Removing a student affects the group roster, **not past lessons**, personal boards or homework.
- Weekly slot additions/removals appear in Mathroom, but don't create duplicate scheduled sessions.
- Service-role-only SQL RPC cannot be called with anon or normal authenticated credentials.
- CRM failures are surfaced and do not roll back a successful CRM mutation.

## QA gate: video

- Teacher plus seven distinct pupils from separate devices can join; ninth identity is rejected by LiveKit room maxParticipants=8.
- Multiple devices for one pupil use the same participant identity; previous session should disconnect.
- Invalid access token, wrong student session, unrelated teacher, expired/completed lesson cannot obtain a fresh join token.
- Joining without camera/mic permission and switching devices works.
- No raw media starts until user explicitly clicks Connect, and group-video SDK loads on demand.
- Loss of connectivity and reconnect; mobile Safari/Android; weak network and TURN use; screenshare if needed later.
- Removing an invited student calls the SFU kick endpoint. **A previously minted token remains valid until expiry (currently 2 minutes), so revocation is not instantaneous.** For high-assurance immediate revocation, require a server-side join webhook/allowlist or room rotation; do not claim immediate revocation without it.
- Teacher completes group lesson -> SFU room is closed; test to ensure stale tokens cannot regain entry.
- One-on-one video remains on the existing WebRTC implementation and is not changed.

## Known limitations

- No production deployment or real browser/multidevice tests have been performed here.
- There is **no automatic backfill of historical CRM group attendance** to Mathroom.
- CRM deletions do not automatically delete Mathroom historical group records; manage archiving explicitly.
- Once a CRM group is imported, it is intentionally read-only from Mathroom to avoid two competing sources of truth.
- Group teacher moderation/force mute, attendance per pupil, video recording, and robust token revocation need follow-up work.
- The client uses LiveKit SDK 2.26.2 from a pinned CDN, while the token service uses server-sdk 2.20.2.
