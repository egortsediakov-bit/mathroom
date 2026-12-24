-- Persistent Mathroom learning groups (experimental v109).
-- Requires 20261218130000_group_lessons_v108.sql first.
-- Run on a TEST Supabase project after taking a backup.
begin;

create table if not exists public.mathroom_groups (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  grade int not null check (grade between 1 and 11),
  program text not null default '',
  notes text not null default '',
  crm_external_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_mr_group_teacher_name
  on public.mathroom_groups (teacher_id, lower(btrim(name)));
create unique index if not exists idx_mr_group_crm_key
  on public.mathroom_groups(teacher_id,crm_external_id)
  where crm_external_id is not null;
create index if not exists idx_mr_groups_teacher
  on public.mathroom_groups(teacher_id,active,name);

create table if not exists public.mathroom_group_members (
  group_id uuid not null references public.mathroom_groups(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id,student_id)
);
create index if not exists idx_mr_group_member_student on public.mathroom_group_members(student_id);

alter table public.lessons
  add column if not exists group_id uuid references public.mathroom_groups(id) on delete set null;
create index if not exists idx_mr_lessons_group on public.lessons(group_id,scheduled_at);

alter table public.mathroom_groups enable row level security;
alter table public.mathroom_group_members enable row level security;
grant select,insert,update,delete on public.mathroom_groups to authenticated;
grant select,insert,update,delete on public.mathroom_group_members to authenticated;

drop policy if exists mr_groups_teacher on public.mathroom_groups;
create policy mr_groups_teacher on public.mathroom_groups for all to authenticated
using (teacher_id=auth.uid())
with check (teacher_id=auth.uid());

drop policy if exists mr_group_members_teacher on public.mathroom_group_members;
create policy mr_group_members_teacher on public.mathroom_group_members for all to authenticated
using (
  exists(select 1 from public.mathroom_groups g
         where g.id=group_id and g.teacher_id=auth.uid())
)
with check (
  exists(select 1 from public.mathroom_groups g
         join public.students st on st.id=student_id
         where g.id=group_id and g.teacher_id=auth.uid()
           and st.teacher_id=g.teacher_id)
);

-- Serialize membership updates with row lock to enforce no more than 7
-- unique students per group, even when two devices write concurrently.
create or replace function public.mathroom_group_member_guard()
returns trigger language plpgsql security definer
set search_path=public,pg_temp
as $group_member_guard$
declare
  v_teacher uuid;
  v_grade integer;
  v_count integer;
begin
  if tg_op='UPDATE' then
    if old.group_id is distinct from new.group_id
       or old.student_id is distinct from new.student_id then
      raise exception 'mathroom_group_member_identity_immutable' using errcode='23514';
    end if;
    return new;
  end if;
  select g.teacher_id,g.grade into v_teacher,v_grade
    from public.mathroom_groups g where g.id=new.group_id for update;
  if not found then
    raise exception 'mathroom_group_not_found' using errcode='23503';
  end if;
  if not exists (
    select 1 from public.students s
    where s.id=new.student_id and s.teacher_id=v_teacher
      and s.grade=v_grade and s.active=true
  ) then
    raise exception 'mathroom_group_student_grade_or_teacher_mismatch' using errcode='23514';
  end if;
  select count(*) into v_count from public.mathroom_group_members
    where group_id=new.group_id;
  if v_count>=7 then
    raise exception 'mathroom_group_capacity_exceeded' using errcode='23514';
  end if;
  return new;
end;
$group_member_guard$;
revoke all on function public.mathroom_group_member_guard() from public, anon, authenticated;
drop trigger if exists trg_mathroom_group_member_guard on public.mathroom_group_members;
create trigger trg_mathroom_group_member_guard
before insert or update of group_id,student_id
on public.mathroom_group_members
for each row execute function public.mathroom_group_member_guard();

create or replace function public.mathroom_group_grade_guard()
returns trigger language plpgsql security definer
set search_path=public,pg_temp
as $group_grade_guard$
begin
  if new.grade is distinct from old.grade and exists (
    select 1 from public.mathroom_group_members gm
    join public.students s on s.id=gm.student_id
    where gm.group_id=new.id and s.grade<>new.grade
  ) then
    raise exception 'mathroom_group_grade_conflicts_with_members' using errcode='23514';
  end if;
  return new;
end;
$group_grade_guard$;
revoke all on function public.mathroom_group_grade_guard() from public, anon, authenticated;
drop trigger if exists trg_mathroom_group_grade_guard on public.mathroom_groups;
create trigger trg_mathroom_group_grade_guard
before update of grade on public.mathroom_groups
for each row execute function public.mathroom_group_grade_guard();

-- Atomic creation of a group lesson or short finite weekly series.
-- A group lesson keeps its own participant snapshot, so future edits to the
-- group roster do not silently change existing lessons or attendance.
create or replace function public.mathroom_create_group_lessons(
  p_group_id uuid,
  p_topic_id uuid default null,
  p_scheduled_at timestamptz default null,
  p_duration_minutes integer default 60,
  p_repeat_count integer default 1,
  p_interval_weeks integer default 1,
  p_start_now boolean default false
) returns jsonb
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare
  v_group public.mathroom_groups%rowtype;
  v_student_ids uuid[];
  v_student uuid;
  v_lesson_id uuid;
  v_created uuid[] := array[]::uuid[];
  v_series uuid;
  v_i integer;
  v_at timestamptz;
begin
  if auth.uid() is null then raise exception 'authentication_required'; end if;
  if p_duration_minutes not between 15 and 240 then
    raise exception 'invalid_lesson_duration' using errcode='23514';
  end if;
  if p_repeat_count not between 1 and 16 or p_interval_weeks not between 1 and 4 then
    raise exception 'invalid_group_recurrence' using errcode='23514';
  end if;
  if p_start_now and (p_repeat_count<>1 or p_scheduled_at is not null) then
    raise exception 'invalid_immediate_group_lesson' using errcode='23514';
  end if;
  if not p_start_now and p_scheduled_at is null then
    raise exception 'group_lesson_schedule_required' using errcode='23514';
  end if;
  select * into v_group from public.mathroom_groups
    where id=p_group_id and teacher_id=auth.uid() and active=true for update;
  if not found then
    raise exception 'group_not_found_or_inactive' using errcode='42501';
  end if;
  if p_topic_id is not null and not exists (
    select 1 from public.topics t
    where t.id=p_topic_id and t.teacher_id=auth.uid()
  ) then raise exception 'invalid_group_topic' using errcode='42501'; end if;

  select array_agg(s.id order by gm.joined_at,gm.student_id)
    into v_student_ids
    from public.mathroom_group_members gm
    join public.students s on s.id=gm.student_id
    where gm.group_id=p_group_id and s.active=true
      and s.teacher_id=auth.uid() and s.grade=v_group.grade;
  if coalesce(array_length(v_student_ids,1),0) not between 1 and 7 then
    raise exception 'group_must_have_one_to_seven_active_students' using errcode='23514';
  end if;

  if p_repeat_count>1 then v_series:=gen_random_uuid();end if;
  for v_i in 1..p_repeat_count loop
    v_at:=case when p_start_now then now()
               else p_scheduled_at+(v_i-1)*p_interval_weeks*interval '7 days' end;
    insert into public.lessons (
      teacher_id,student_id,topic_id,group_id,is_group,scheduled_at,
      duration_minutes,status,started_at,recurrence_series_id,
      recurrence_position,recurrence_total,recurrence_interval_weeks
    ) values (
      auth.uid(),v_student_ids[1],p_topic_id,p_group_id,true,
      case when p_start_now then null else v_at end,
      p_duration_minutes,
      case when p_start_now then 'in_progress' else 'assigned' end,
      case when p_start_now then v_at else null end,
      v_series,
      case when v_series is null then null else v_i end,
      case when v_series is null then null else p_repeat_count end,
      case when v_series is null then null else p_interval_weeks end
    ) returning id into v_lesson_id;
    insert into public.lesson_participants(lesson_id,student_id)
      select v_lesson_id,student_id
      from unnest(v_student_ids[2:array_length(v_student_ids,1)]) as invited(student_id);
    v_created:=array_append(v_created,v_lesson_id);
  end loop;
  return jsonb_build_object(
    'lesson_ids',to_jsonb(v_created),
    'student_count',array_length(v_student_ids,1)
  );
end;
$$;

revoke all on function public.mathroom_create_group_lessons(uuid,uuid,timestamptz,integer,integer,integer,boolean) from public, anon, authenticated;
grant execute on function public.mathroom_create_group_lessons(uuid,uuid,timestamptz,integer,integer,integer,boolean) to authenticated;


-- Save a complete group roster in one transaction, without partial
-- removal/addition if a later validation or constraint fails.
create or replace function public.mathroom_save_group(
  p_group_id uuid,
  p_name text,
  p_grade integer,
  p_program text,
  p_notes text,
  p_member_ids uuid[]
) returns uuid
language plpgsql security definer
set search_path=public,pg_temp
as $$
declare
  v_id uuid;
  v_ids uuid[] := coalesce(p_member_ids,array[]::uuid[]);
  v_count int;
  v_valid int;
begin
  if auth.uid() is null then raise exception 'authentication_required';end if;
  if char_length(btrim(coalesce(p_name,''))) not between 1 and 120 then
    raise exception 'invalid_group_name' using errcode='23514';
  end if;
  if p_grade not between 1 and 11 then
    raise exception 'invalid_group_grade' using errcode='23514';
  end if;
  v_count:=coalesce(array_length(v_ids,1),0);
  if v_count>7 then
    raise exception 'mathroom_group_capacity_exceeded' using errcode='23514';
  end if;
  if (select count(distinct student_id) from unnest(v_ids) as u(student_id))<>v_count then
    raise exception 'duplicate_group_student' using errcode='23514';
  end if;
  select count(*) into v_valid from public.students s
    where s.id=any(v_ids) and s.teacher_id=auth.uid()
      and s.grade=p_grade and s.active=true;
  if v_valid<>v_count then
    raise exception 'group_students_must_be_active_same_grade_teacher' using errcode='23514';
  end if;
  if p_group_id is null then
    insert into public.mathroom_groups(teacher_id,name,grade,program,notes)
    values(auth.uid(),btrim(p_name),p_grade,coalesce(p_program,''),coalesce(p_notes,''))
    returning id into v_id;
  else
    select id into v_id from public.mathroom_groups
      where id=p_group_id and teacher_id=auth.uid() for update;
    if not found then raise exception 'group_not_found' using errcode='42501';end if;
    delete from public.mathroom_group_members gm
      where gm.group_id=v_id and not (gm.student_id=any(v_ids));
    update public.mathroom_groups
      set name=btrim(p_name),grade=p_grade,program=coalesce(p_program,''),
          notes=coalesce(p_notes,''),updated_at=now()
      where id=v_id and teacher_id=auth.uid();
  end if;
  insert into public.mathroom_group_members(group_id,student_id)
    select v_id,u.student_id from unnest(v_ids) as u(student_id)
    where not exists (
      select 1 from public.mathroom_group_members existing
      where existing.group_id=v_id and existing.student_id=u.student_id
    )
    on conflict(group_id,student_id) do nothing;
  return v_id;
end;
$$;
revoke all on function public.mathroom_save_group(uuid,text,integer,text,text,uuid[]) from public, anon, authenticated;
grant execute on function public.mathroom_save_group(uuid,text,integer,text,text,uuid[]) to authenticated;

commit;
