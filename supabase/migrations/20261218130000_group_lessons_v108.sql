-- Group lessons v108: additive migration. Run once in Supabase SQL Editor.
-- Does not replace existing individual lesson permissions or modify old lessons.
begin;

alter table public.lessons
  add column if not exists is_group boolean not null default false;
alter table public.board_pages
  add column if not exists lesson_id uuid references public.lessons(id) on delete cascade;

create index if not exists idx_mr_group_boards_lesson on public.board_pages(lesson_id);

create table if not exists public.lesson_participants (
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (lesson_id, student_id)
);
create index if not exists idx_mr_lesson_participants_student on public.lesson_participants(student_id, lesson_id);
alter table public.lesson_participants enable row level security;

-- A teacher can invite only their own students into their own lessons.
drop policy if exists mr_group_participants_teacher on public.lesson_participants;
create policy mr_group_participants_teacher on public.lesson_participants
for all to authenticated
using (exists (
  select 1 from public.lessons l
  join public.students st on st.id = lesson_participants.student_id
  where l.id = lesson_participants.lesson_id
    and l.teacher_id = auth.uid()
    and st.teacher_id = auth.uid()
    and st.id <> l.student_id
))
with check (exists (
  select 1 from public.lessons l
  join public.students st on st.id = lesson_participants.student_id
  where l.id = lesson_participants.lesson_id
    and l.teacher_id = auth.uid()
    and st.teacher_id = auth.uid()
    and st.id <> l.student_id
));

-- Guests may see their own invitation, but not the private roster.
drop policy if exists mr_group_participants_student on public.lesson_participants;
create policy mr_group_participants_student on public.lesson_participants
for select to authenticated using (public.is_my_student(student_id));

-- SECURITY DEFINER is necessary to evaluate membership without RLS recursion.
create or replace function public.mathroom_is_group_participant(p_lesson_id uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.student_sessions ss
    join public.lesson_participants lp on lp.student_id = ss.student_id
    join public.lessons l on l.id = lp.lesson_id
    where ss.auth_user_id = auth.uid()
      and lp.lesson_id = p_lesson_id
      and l.is_group
  );
$$;
revoke all on function public.mathroom_is_group_participant(uuid) from public;
grant execute on function public.mathroom_is_group_participant(uuid) to authenticated;

-- Only the invited student can read their group lesson.
drop policy if exists mr_group_lessons_student on public.lessons;
create policy mr_group_lessons_student on public.lessons
for select to authenticated using (public.mathroom_is_group_participant(id));

-- The lesson board is scoped by lesson_id; never grant access to the primary
-- student's private, persistent board (where lesson_id IS NULL).
drop policy if exists mr_group_board_read on public.board_pages;
create policy mr_group_board_read on public.board_pages
for select to authenticated
using (lesson_id is not null and public.mathroom_is_group_participant(lesson_id));

drop policy if exists mr_group_board_update on public.board_pages;
create policy mr_group_board_update on public.board_pages
for update to authenticated
using (lesson_id is not null and public.mathroom_is_group_participant(lesson_id))
with check (lesson_id is not null and public.mathroom_is_group_participant(lesson_id));

drop policy if exists mr_group_live_read on public.lesson_live_state;
create policy mr_group_live_read on public.lesson_live_state
for select to authenticated
using (public.mathroom_is_group_participant(lesson_id));

drop policy if exists mr_group_board_versions_read on public.lesson_board_versions;
create policy mr_group_board_versions_read on public.lesson_board_versions
for select to authenticated using (public.mathroom_is_group_participant(lesson_id));

-- Broadcast permissions for the same lesson board and page navigation.
-- Existing board policies remain untouched (they handle 1:1 rooms).
drop policy if exists mr_group_realtime_read on realtime.messages;
create policy mr_group_realtime_read on realtime.messages
for select to authenticated using (
  realtime.messages.extension = 'broadcast'
  and (
    ((select realtime.topic()) like 'board:%'
      and exists (
        select 1 from public.board_pages p
        where p.id::text = split_part((select realtime.topic()), ':', 2)
          and p.lesson_id is not null
          and public.mathroom_is_group_participant(p.lesson_id)
      ))
    or ((select realtime.topic()) like 'student:%:%:pages'
      and exists (
        select 1 from public.lessons l
        where l.id::text = split_part((select realtime.topic()), ':', 3)
          and l.student_id::text = split_part((select realtime.topic()), ':', 2)
          and public.mathroom_is_group_participant(l.id)
      ))
  )
);

drop policy if exists mr_group_realtime_write on realtime.messages;
create policy mr_group_realtime_write on realtime.messages
for insert to authenticated with check (
  realtime.messages.extension = 'broadcast'
  and (
    ((select realtime.topic()) like 'board:%'
      and exists (
        select 1 from public.board_pages p
        where p.id::text = split_part((select realtime.topic()), ':', 2)
          and p.lesson_id is not null
          and public.mathroom_is_group_participant(p.lesson_id)
      ))
    or ((select realtime.topic()) like 'student:%:%:pages'
      and exists (
        select 1 from public.lessons l
        where l.id::text = split_part((select realtime.topic()), ':', 3)
          and l.student_id::text = split_part((select realtime.topic()), ':', 2)
          and public.mathroom_is_group_participant(l.id)
      ))
  )
);

-- Return only student-safe fields (not lessons.private_notes etc.).
-- Includes the primary student, so the existing RPC can be overlaid with
-- the group's is_group flag.
create or replace function public.mathroom_my_group_lessons()
returns jsonb language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', l.id,
      'teacher_id', l.teacher_id,
      'student_id', l.student_id,
      'topic_id', l.topic_id,
      'scheduled_at', l.scheduled_at,
      'duration_minutes', l.duration_minutes,
      'status', l.status,
      'started_at', l.started_at,
      'completed_at', l.completed_at,
      'public_summary', l.public_summary,
      'homework_plan', l.homework_plan,
      'is_group', true,
      'topics', case when t.id is null then null
                     else jsonb_build_object('title', t.title) end
    ) order by l.created_at desc
  ), '[]'::jsonb)
  from public.student_sessions ss
  join public.lessons l on l.is_group
  left join public.lesson_participants lp
    on lp.lesson_id = l.id and lp.student_id = ss.student_id
  left join public.topics t on t.id = l.topic_id
  where ss.auth_user_id = auth.uid()
    and (l.student_id = ss.student_id or lp.student_id is not null);
$$;
revoke all on function public.mathroom_my_group_lessons() from public;
grant execute on function public.mathroom_my_group_lessons() to authenticated;

commit;
