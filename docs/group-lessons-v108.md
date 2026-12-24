# Mathroom group lessons — experimental v108

This branch is **not deployed** to production. Existing individual lessons remain unchanged.

## Group size (fixed requirement)
- **Exactly one teacher and no more than seven unique students** in the room (eight people total).
- The lesson's existing primary student counts as student #1; therefore the teacher may invite at most **six additional students**.
- The invitations UI shows a live `1–7 / 7` counter, disables unselected checkboxes at capacity, and blocks over-limit saves.
- A PostgreSQL row-level trigger serializes invitations by locking the lesson row and rejects an eighth student (including concurrent requests).
- Limiting invited student IDs does **not** by itself limit multiple devices logged in as one student. Future group-media admission must enforce a single active media seat per student, or otherwise a maximum of seven student media sessions.
- For eight-way video, plan around an **SFU-based** design rather than reusing the existing single-peer 1:1 WebRTC session. Group audio/video remains unimplemented.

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
5. Select six guest pupils (seven students including the primary), verify the counter reads **7 из 7**, and that further unselected student checkboxes become disabled.
6. Save, copy and send each pupil's **own** access link.
7. Verify all invited pupil devices display the same lesson board and can draw concurrently.
8. Verify an eighth student cannot be invited, including concurrent API inserts, and that an uninvited pupil cannot access the board, lesson details, realtime broadcast, or other pupils' personal material.
9. Remove an invited student and check their access is revoked on refresh/reconnect. Realtime channels already connected may need a forced disconnect; do not treat revocation as instantaneous until tested.
10. Verify individual video calls, personal lessons, homework and board exports still work.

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
