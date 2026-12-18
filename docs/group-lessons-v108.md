# Mathroom group lessons — experimental v108

This branch is **not deployed** to production. Existing individual lessons remain unchanged.

## Features
- Teachers invite several existing students into one live lesson using **Участники**.
- Each student keeps their own personal access token. Do **not** distribute the host student's token to all pupils.
- Invitees see the same lesson, task/timer, and whiteboard. Board edits remain attributed to the actual student.
- Group participants receive *no access* to the host student's personal boards, homework or tests.
- The existing two-person WebRTC service is intentionally disabled for group lessons. **Group audio/video is not implemented yet**; a multi-party media architecture is required.

## Installation
1. Make a Supabase backup.
2. In the Supabase SQL Editor execute `supabase/migrations/20261218130000_group_lessons_v108.sql` once. The migration is additive.
3. Deploy the branch to a separate test environment (do not switch GitHub Pages production to the branch until tests pass).
4. Sign in as teacher; create a quick room with an existing student; open **Участники** and select 2 more pupils.
5. Save, copy and send each pupil's **own** access link.
6. Verify all pupil devices display the same lesson board and can draw concurrently.
7. Verify an uninvited pupil cannot access the board, lesson details, realtime broadcast, or other pupils' personal material.
8. Remove an invited student and check their access is revoked on refresh/reconnect. Realtime channels already connected may need a forced disconnect; do not treat revocation as instantaneous until tested.
9. Verify individual video calls, personal lessons, homework and board exports still work.

## Limits / prerequisites
- Supabase migrations are **not executed by pushing to GitHub**; the SQL migration must be applied explicitly.
- Teacher must enter the lesson first to create its first board page before students try to join.
- The old room ownership model relies on a primary student_id. A group lesson shares only its lesson-scoped board and live state.
- For real-world group classes, implement per-peer WebRTC (or a vetted SFU) with authenticated participant IDs, participant tiles, moderation and proper disconnect/revocation. Current one-peer implementation must not be used to connect multiple pupils.
- Group attendance and per-pupil lesson reports are not yet implemented; do not assume one group lesson counts as individual attendance.

## QA state
- Source inspection and integration changes completed.
- **Not yet browser tested** against a live Supabase project or with multiple real devices.
- **Not yet merged** into main.
