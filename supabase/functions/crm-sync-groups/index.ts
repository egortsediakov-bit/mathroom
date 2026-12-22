import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.75.0";

// CRM is the only source of group roster data. Never accept arbitrary
// pupil IDs, teacher IDs, or group membership from the browser.
const CRM_API_URL = Deno.env.get("KOTOMATIKA_CRM_API_URL") ||
  "https://functions.yandexcloud.net/d4ebvaiffdtsos840t16";
const ALLOWED_ORIGINS = new Set(["https://admin.kotomatika.ru"]);
const MAX_GROUPS_PER_REQUEST = 100;
const MAX_GROUP_STUDENTS = 7;

const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin)
    ? origin : "https://admin.kotomatika.ru",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
  "Cache-Control": "no-store",
  Vary: "Origin",
});
const respond = (value: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(origin) },
  });
const asText = (value: unknown) => String(value ?? "").trim();
function gradeOf(value: unknown): number | null {
  const match = asText(value).match(/^(1[01]|[1-9])(?:\s*класс)?$/i);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 1 && n <= 11 ? n : null;
}
function asTime(raw: unknown) {
  const s = asText(raw);
  const match = s.match(/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return match ? `${match[1]}:${match[2]}` : null;
}
const isActiveStudent = (s: Record<string, unknown>) =>
  s.status === "Активен" || s.status === "Активный" || s.active === true;
const isActiveMember = (m: Record<string, unknown>) =>
  m.status === "Активен" || m.active === true;
const isActiveGroup = (g: Record<string, unknown>) =>
  !["Закрыта", "Закрыта группа", "Архив", "Архивная", "Закрыто"].includes(asText(g.status)) &&
  g.active !== false;
type JsonObj = Record<string, unknown>;
type GroupPrepared = {
  id: string;
  teacherKey: string;
  group: JsonObj;
  members: JsonObj[];
  slots: JsonObj[];
};
function prepareGroup(
  g: JsonObj,
  students: JsonObj[],
  memberships: JsonObj[],
  slots: JsonObj[],
): GroupPrepared {
  const id = asText(g.id);
  const teacherKey = asText(g.teacher_id);
  const name = asText(g.name);
  const grade = gradeOf(g.grade);
  if (!id || id.length > 128 || !teacherKey || teacherKey === "Не назначен" ||
      !grade || !name || name.length > 120) {
    throw new Error("У группы не заполнены ID, преподаватель, класс или название");
  }
  const membersForGroup = memberships.filter(m =>
    asText(m.group_id) === id && isActiveMember(m));
  if (membersForGroup.length > MAX_GROUP_STUDENTS) {
    throw new Error(`В группе ${membersForGroup.length} учеников, максимум ${MAX_GROUP_STUDENTS}`);
  }
  const unique = new Set<string>();
  const members = membersForGroup.map(m => {
    const studentId = asText(m.student_id);
    if (!studentId || unique.has(studentId)) throw new Error("Дублирование ID ученика в составе");
    unique.add(studentId);
    const s = students.find(st => asText(st.id) === studentId);
    if (!s || !isActiveStudent(s)) throw new Error(`Ученик CRM ${studentId} неактивен или отсутствует`);
    const studentGrade = gradeOf(s.grade);
    if (studentGrade !== grade) throw new Error(`У ученика CRM ${studentId} другой класс`);
    const studentTeacher = asText(s.teacher_id);
    if (studentTeacher && studentTeacher !== "Не назначен" && studentTeacher !== teacherKey) {
      // Do not move a Mathroom student or their personal data between teachers.
      throw new Error(`У ученика CRM ${studentId} другой преподаватель`);
    }
    const studentName = asText(s.student_name);
    if (!studentName) throw new Error(`У ученика CRM ${studentId} нет имени`);
    return {
      id:studentId,name:studentName,grade,
      source_lead_id:asText(s.source_lead_id)||null,
    };
  });

  const matchingSlots = slots.filter(s => asText(s.group_id) === id);
  const preparedSlots = matchingSlots.map(slot => {
    const slotId=asText(slot.id);
    const weekday=Number(slot.weekday);
    const startTime=asTime(slot.start_time);
    const duration=Number(slot.duration_min ?? 60);
    if (!slotId || !Number.isInteger(weekday) || weekday < 1 || weekday > 7 ||
        !startTime || !Number.isInteger(duration) || duration < 15 || duration > 240) {
      throw new Error("Некорректный день/время или длительность занятия в CRM");
    }
    return {
      id:slotId,weekday,start_time:startTime,
      duration_minutes:duration,active:slot.active !== false,
    };
  });
  return {
    id, teacherKey,
    group: {
      id,name,grade,program:asText(g.program),notes:asText(g.notes),
      active:isActiveGroup(g),
    },
    members,slots:preparedSlots,
  };
}

Deno.serve(async req => {
  const origin=req.headers.get("origin");
  if (req.method==="OPTIONS")return new Response(null,{status:204,headers:cors(origin)});
  if (req.method!=="POST")return respond({ok:false,error:"Method not allowed"},405,origin);
  if (origin && !ALLOWED_ORIGINS.has(origin))return respond({ok:false,error:"Origin not allowed"},403,origin);

  let input: { sessionToken?:string;groupId?:string;dryRun?:boolean };
  try { input=await req.json() } catch {
    return respond({ok:false,error:"Некорректный JSON"},400,origin);
  }
  const token=asText(input.sessionToken);
  if (!token || token.length>4096) return respond({ok:false,error:"Требуется активная сессия CRM"},401,origin);

  // The trusted CRM server resolves all data, including the group roster.
  let crm:JsonObj;
  try {
    const signal=AbortSignal.timeout(15000);
    const res=await fetch(CRM_API_URL,{
      method:"POST",signal,
      headers:{"Content-Type":"application/json","Accept":"application/json"},
      body:JSON.stringify({action:"bootstrap",sessionToken:token}),
    });
    const data=await res.json().catch(()=>null);
    if (!res.ok || !data?.ok) return respond({ok:false,error:"CRM-сессия недействительна"},401,origin);
    crm=data as JsonObj;
  } catch {
    return respond({ok:false,error:"Не удалось проверить CRM-сессию"},502,origin);
  }

  const groups=Array.isArray(crm.groups)?crm.groups as JsonObj[]:[];
  const students=Array.isArray(crm.students)?crm.students as JsonObj[]:[];
  const memberships=Array.isArray(crm.groupMembers)?crm.groupMembers as JsonObj[]:[];
  const slots=Array.isArray(crm.groupSlots)?crm.groupSlots as JsonObj[]:[];
  const requested=asText(input.groupId);
  if (requested && !groups.some(g=>asText(g.id)===requested)) {
    return respond({ok:false,error:"Группа не найдена в CRM"},404,origin);
  }
  const chosen=requested?groups.filter(g=>asText(g.id)===requested):groups;
  if (chosen.length>MAX_GROUPS_PER_REQUEST) {
    return respond({ok:false,error:"Слишком много групп для одного запроса"},413,origin);
  }
  const dryRun=input.dryRun===true;
  const supabaseUrl=Deno.env.get("SUPABASE_URL");
  const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if ((!supabaseUrl || !serviceKey) && !dryRun) {
    return respond({ok:false,error:"Mathroom service credentials unavailable"},500,origin);
  }
  const db=!dryRun?createClient(supabaseUrl!,serviceKey!,{
    auth:{persistSession:false,autoRefreshToken:false},
  }):null;
  const results:JsonObj[]=[];
  for(const g of chosen) {
    const id=asText(g.id);
    try {
      const prepared=prepareGroup(g,students,memberships,slots);
      if(dryRun){
        results.push({
          crmGroupId:id,status:"ready",
          groupName:prepared.group.name,
          teacher:prepared.teacherKey,
          students:prepared.members.length,slots:prepared.slots.length,
        });
        continue;
      }
      const {data,error}=await db!.rpc("mathroom_import_crm_group",{
        p_teacher_key:prepared.teacherKey,
        p_group:prepared.group,
        p_members:prepared.members,
        p_slots:prepared.slots,
      });
      if(error)throw new Error(error.message);
      results.push({crmGroupId:id,status:"synced",...data});
    }catch(error){
      const description=error instanceof Error?error.message:String(error);
      console.warn("[crm-sync-groups] group rejected",id,description);
      results.push({crmGroupId:id,status:"error",error:description.slice(0,240)});
    }
  }
  const failed=results.filter(r=>r.status==="error").length;
  return respond({
    ok:failed===0,partial:failed>0,
    dryRun,checked:results.length,
    synced:results.filter(r=>r.status==="synced").length,
    failed,results,
  },failed?207:200,origin);
});
