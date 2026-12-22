-- CRM -> Mathroom groups v110. Requires v108 and v109 migrations.
-- Run only on a test Supabase project first. Service-only transaction endpoint.
begin;

alter table public.students add column if not exists crm_student_id text;
create unique index if not exists mathroom_students_crm_student_id_uq
  on public.students(crm_student_id) where crm_student_id is not null;

create table if not exists public.mathroom_group_slots (
  group_id uuid not null references public.mathroom_groups(id) on delete cascade,
  crm_slot_id text not null,
  weekday smallint not null check (weekday between 1 and 7),
  start_time time not null,
  duration_minutes int not null check(duration_minutes between 15 and 240),
  active boolean not null default true,
  primary key(group_id,crm_slot_id)
);
alter table public.mathroom_group_slots enable row level security;
drop policy if exists mr_group_slots_teacher on public.mathroom_group_slots;
create policy mr_group_slots_teacher on public.mathroom_group_slots
  for select to authenticated using (
    exists(select 1 from public.mathroom_groups g
      where g.id=group_id and g.teacher_id=auth.uid())
  );

-- Grant this function only to the backend's service_role.
-- The Edge Function must verify the CRM session against CRM bootstrap first.
create or replace function public.mathroom_import_crm_group(
  p_teacher_key text,
  p_group jsonb,
  p_members jsonb,
  p_slots jsonb
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare
  v_teacher uuid;
  v_group uuid;
  v_crm_group text;
  v_name text;
  v_grade int;
  v_active boolean;
  v_member jsonb;
  v_slot jsonb;
  v_crm_student text;
  v_crm_lead text;
  v_student uuid;
  v_by_lead uuid;
  v_by_crm uuid;
  v_existing_teacher uuid;
  v_student_name text;
  v_ids uuid[]:=array[]::uuid[];
  v_count int;
  v_slot_count int:=0;
  v_row record;
begin
  if current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
     and auth.role() is distinct from 'service_role' then
    raise exception 'service_role_only' using errcode='42501';
  end if;

  select id into strict v_teacher from public.teachers
    where crm_teacher_key=btrim(p_teacher_key)
      and access_enabled=true;

  if jsonb_typeof(p_group)<>'object'
     or jsonb_typeof(p_members)<>'array'
     or jsonb_typeof(p_slots)<>'array' then
    raise exception 'invalid_crm_group_payload' using errcode='23514';
  end if;
  v_crm_group=btrim(coalesce(p_group->>'id',''));
  v_name=btrim(coalesce(p_group->>'name',''));
  v_grade=(p_group->>'grade')::int;
  v_active=coalesce((p_group->>'active')::boolean,true);
  if length(v_crm_group)<1 or length(v_crm_group)>128
    or char_length(v_name) not between 1 and 120
    or v_grade not between 1 and 11 then
    raise exception 'invalid_crm_group_identity' using errcode='23514';
  end if;
  v_count=jsonb_array_length(p_members);
  if v_count>7 then
    raise exception 'crm_group_over_capacity' using errcode='23514';
  end if;
  if jsonb_array_length(p_slots)>30 then
    raise exception 'too_many_group_slots' using errcode='23514';
  end if;

  -- Do not silently duplicate a group when CRM changes its teacher.
  if exists (
    select 1 from public.mathroom_groups
    where crm_external_id=v_crm_group and teacher_id<>v_teacher
  ) then
    raise exception 'crm_group_teacher_transfer_requires_manual_review'
      using errcode='23514';
  end if;
  -- CRM's stable group ID is authoritative. Never match groups by name.
  select id into v_group from public.mathroom_groups
    where teacher_id=v_teacher and crm_external_id=v_crm_group for update;
  if v_group is null then
    insert into public.mathroom_groups(
      teacher_id,name,grade,program,notes,active,crm_external_id
    ) values (
      v_teacher,v_name,v_grade,
      left(coalesce(p_group->>'program',''),200),
      left(coalesce(p_group->>'notes',''),5000),
      v_active,v_crm_group
    ) returning id into v_group;
  else
    -- Previous members of a different grade must be removed before updating
    -- the group grade, since v109 correctly guards incompatible members.
    delete from public.mathroom_group_members gm
      using public.students s
      where gm.group_id=v_group and s.id=gm.student_id and s.grade<>v_grade;
    update public.mathroom_groups set
      name=v_name,grade=v_grade,
      program=left(coalesce(p_group->>'program',''),200),
      notes=left(coalesce(p_group->>'notes',''),5000),
      active=v_active,updated_at=now()
    where id=v_group;
  end if;

  -- Resolve student IDs by CRM IDs, not name. Only a *unique* historical
  -- lead ID is allowed as a secondary exact match.
  for v_member in select value from jsonb_array_elements(p_members) loop
    v_crm_student=btrim(coalesce(v_member->>'id',''));
    v_crm_lead=nullif(btrim(coalesce(v_member->>'source_lead_id','')),'');
    v_student_name=btrim(coalesce(v_member->>'name',''));
    if length(v_crm_student) not between 1 and 128
      or char_length(v_student_name) not between 1 and 200
      or (v_member->>'grade')::int<>v_grade then
      raise exception 'invalid_crm_group_member' using errcode='23514';
    end if;

    v_by_crm=null;
    v_by_lead=null;
    select id into v_by_crm from public.students
      where crm_student_id=v_crm_student;
    if v_crm_lead is not null then
      select id into v_by_lead from public.students
      where crm_lead_id=v_crm_lead;
    end if;
    if v_by_crm is not null and v_by_lead is not null
       and v_by_crm<>v_by_lead then
      raise exception 'crm_student_identity_conflict' using errcode='23514';
    end if;
    v_student=coalesce(v_by_crm,v_by_lead);
    if v_student is not null then
      select teacher_id into v_existing_teacher from public.students
        where id=v_student for update;
      if v_existing_teacher<>v_teacher then
        raise exception 'crm_student_belongs_to_other_teacher' using errcode='23514';
      end if;
      update public.students set
        name=v_student_name,grade=v_grade,active=true,
        crm_student_id=v_crm_student,
        crm_lead_id=coalesce(crm_lead_id,v_crm_lead)
      where id=v_student;
    else
      -- A manually-created Mathroom pupil might already be this child.
      -- Stop for manual identity resolution instead of duplicating on FIO.
      if exists (
        select 1 from public.students s
        where s.teacher_id=v_teacher and s.grade=v_grade
          and lower(btrim(s.name))=lower(v_student_name)
          and s.crm_student_id is null and s.crm_lead_id is null
      ) then
        raise exception 'manual_student_mapping_required: %',v_crm_student using errcode='23514';
      end if;
      insert into public.students(
        teacher_id,name,grade,active,crm_student_id,crm_lead_id,notes
      ) values (
        v_teacher,v_student_name,v_grade,true,v_crm_student,v_crm_lead,
        'Создан автоматически из CRM для учебной группы'
      ) returning id into v_student;
    end if;
    if v_student=any(v_ids) then
      raise exception 'duplicate_group_member' using errcode='23514';
    end if;
    v_ids:=array_append(v_ids,v_student);
  end loop;

  -- Atomic roster replace. Do not edit historical lesson_participants.
  delete from public.mathroom_group_members
    where group_id=v_group and not (student_id=any(v_ids));
  insert into public.mathroom_group_members(group_id,student_id)
    select v_group, m.student_id from unnest(v_ids) as m(student_id)
    where not exists(
      select 1 from public.mathroom_group_members current
      where current.group_id=v_group and current.student_id=m.student_id
    );

  -- Slot snapshot is for calendar display, not automatic lesson creation.
  delete from public.mathroom_group_slots where group_id=v_group;
  for v_slot in select value from jsonb_array_elements(p_slots) loop
    if length(btrim(coalesce(v_slot->>'id',''))) not between 1 and 128 then
      raise exception 'invalid_crm_slot_id' using errcode='23514';
    end if;
    insert into public.mathroom_group_slots(
      group_id,crm_slot_id,weekday,start_time,duration_minutes,active
    ) values (
      v_group,v_slot->>'id',(v_slot->>'weekday')::smallint,
      (v_slot->>'start_time')::time,(v_slot->>'duration_minutes')::int,
      coalesce((v_slot->>'active')::boolean,true)
    );
    v_slot_count:=v_slot_count+1;
  end loop;

  return jsonb_build_object(
    'group_id',v_group,'crm_group_id',v_crm_group,
    'students',coalesce(array_length(v_ids,1),0),'slots',v_slot_count
  );
end;
$$;
revoke all on function public.mathroom_import_crm_group(text,jsonb,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function public.mathroom_import_crm_group(text,jsonb,jsonb,jsonb)
  to service_role;
commit;
