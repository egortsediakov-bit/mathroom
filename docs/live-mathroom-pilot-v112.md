# Pilot LiveKit on the existing Mathroom domain (no staging website)

Status: preparatory source changes only. Main branch and live Supabase have NOT been changed.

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
2. Validate and apply the three SQL group migrations on a disposable DB
   FIRST, checking RLS and rollback; production application must be
   separately planned. This pilot does not require the CRM sync Edge
   Function or enabling the CRM feature flag.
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
