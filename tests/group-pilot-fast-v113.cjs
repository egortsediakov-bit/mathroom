'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');

const jsFiles=['app-v341.js','js/board-v320.js','js/lesson-tools-next.js',
  'js/schedule-v48.js','js/groups-v109.js','js/group-video-v111.js'];
for(const p of jsFiles)assert.doesNotThrow(()=>new Function(read(p)),p+' syntax');

const html=read('index.html');
const build=JSON.parse(read('build.json')).build;
assert.equal(build,'113.0-group-fast-pilot');
assert(html.includes(build),'index version must match build');
const urls=[...html.matchAll(/<script[^>]*src="([^"]+)"[^>]*><\/script>/g)];
assert(urls.length>=57,'expected static modules');
assert(urls.every(x=>/\bdefer\b/.test(x[0])),'do not reintroduce blocking scripts');
for(const u of urls){
  if(u[1].startsWith('./'))assert(fs.existsSync(path.join(root,u[1].slice(2).split('?')[0])),u[1]);
}
const app=read('app-v341.js');
assert(app.includes('await loadTeacherQuick();'),'keep fast entry');
assert(app.includes('warmTeacherData()'),'keep background load');
assert(app.includes("if(S.view==='groups')"),'groups nav missing');
assert(app.includes("sb.from('mathroom_groups')"),'group roster load missing');
assert(!app.includes("sb.from('mathroom_group_slots')"),'CRM migration must not be required');
const video=read('js/group-video-v111.js');
const token=read('supabase/functions/group-video-token/index.ts');
assert(video.includes('group_video_pilot'),'client pilot switch missing');
assert(token.includes('LIVEKIT_PILOT_LESSON_IDS'),'server-side pilot allowlist missing');
const a=read('supabase/migrations/20261218130000_group_lessons_v108.sql');
const b=read('supabase/migrations/20261218173000_persistent_learning_groups_v109.sql');
assert(a.includes('as $group_capacity_guard$'),'SQL function delimiter broken');
assert(a.includes('join public.students st on st.id = ss.student_id and st.active = true'),
  'invited student must be active');
assert(a.includes('and st.teacher_id = l.teacher_id'),
  'a transferred pupil must not read group lessons');
assert(a.includes("join public.students st on st.id = ss.student_id\n    and st.active = true and st.teacher_id = l.teacher_id"),
  'student-safe group list RPC must exclude inactive and transferred students');
for (const migration of [a,b]) {
  if (/revoke all on function public\.[^\n]+ from public;/.test(migration)) {
    throw new Error('incomplete Supabase default function EXECUTE revoke');
  }
}
assert(a.includes('from public, anon, authenticated;') &&
       b.includes('from public, anon, authenticated;'),
  'explicit Supabase role grants must be revoked before safe RPC regrants');

assert(a.includes('join public.students st on st.id = ss.student_id and st.active = true'),
  'inactive invited pupils must not retain lesson access');
assert(a.includes('and st.teacher_id = l.teacher_id'),
  'invitees must still belong to lesson teacher');
assert(b.includes('as $group_member_guard$') && b.includes('$group_member_guard$;'),
  'member guard delimiters broken');
assert(b.includes('as $group_grade_guard$') && b.includes('$group_grade_guard$;'),
  'grade guard delimiters broken');
assert(!/\n\$;\s*\n/.test(b),'v109 contains malformed SQL dollar quote');

assert(!a.includes('create policy mr_group_lessons_student'),'guest direct lesson row access is unsafe');
assert(!a.includes("'public_summary', l.public_summary"),'primary pupil summary must not reach group guests');
assert(!a.includes("'homework_plan', l.homework_plan"),'primary pupil homework must not reach group guests');
assert(a.includes('grant select,insert,update,delete on public.lesson_participants to authenticated;'));
assert(b.includes('grant select,insert,update,delete on public.mathroom_groups to authenticated;'));
assert(b.includes('grant select,insert,update,delete on public.mathroom_group_members to authenticated;'));
assert(b.includes('mathroom_group_member_guard'),'membership capacity guard missing');
assert(b.includes('mathroom_create_group_lessons'),'group lesson RPC missing');
console.log('PASS group-pilot-fast-v113 static integrity checks');
