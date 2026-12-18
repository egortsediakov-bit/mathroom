import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.75.0";
import { AccessToken, LiveKitAPI } from "npm:livekit-server-sdk@2.20.2";

// Server-only group video token issuer. No LiveKit secret reaches the browser.
// Deploy with Supabase JWT verification enabled; auth.getUser verifies JWT.
const origins=new Set([
  "https://egortsediakov-bit.github.io",
  "https://mathroom.kotomatika.ru",
  "http://localhost:5173",
  "http://localhost:8080",
]);
const cors=(origin:string|null)=>({
  "Access-Control-Allow-Origin":origin&&origins.has(origin)?origin:"https://egortsediakov-bit.github.io",
  "Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info",
  "Access-Control-Allow-Methods":"POST, OPTIONS",
  "Cache-Control":"no-store",Vary:"Origin",
});
const respond=(body:unknown,status:number,origin:string|null)=>
  new Response(JSON.stringify(body),{status,headers:{
    "Content-Type":"application/json; charset=utf-8",...cors(origin)
  }});
const roomName=(lessonId:string)=>`mr-group-${lessonId}`;
type Body={lessonId?:string;action?:"join"|"kick"|"end";studentId?:string;accessToken?:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async(req)=>{
  const origin=req.headers.get("origin");
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors(origin)});
  if(req.method!=="POST")return respond({ok:false,error:"method_not_allowed"},405,origin);
  if(origin&&!origins.has(origin))return respond({ok:false,error:"origin_not_allowed"},403,origin);

  const jwt=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"").trim();
  if(!jwt)return respond({ok:false,error:"authentication_required"},401,origin);
  let input:Body;
  try{input=await req.json()}catch{return respond({ok:false,error:"invalid_json"},400,origin)}
  const lessonId=String(input.lessonId||"");
  const action=input.action||"join";
  if(!uuid.test(lessonId)||!["join","kick","end"].includes(action))return respond({ok:false,error:"invalid_request"},400,origin);

  const sbUrl=Deno.env.get("SUPABASE_URL");
  const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey=Deno.env.get("SUPABASE_ANON_KEY")||Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const livekitUrl=Deno.env.get("LIVEKIT_URL");
  const apiKey=Deno.env.get("LIVEKIT_API_KEY");
  const apiSecret=Deno.env.get("LIVEKIT_API_SECRET");
  if(!sbUrl||!serviceKey||!anonKey||!livekitUrl||!apiKey||!apiSecret){
    return respond({ok:false,error:"group_video_not_configured"},503,origin);
  }
  if(!/^wss:\/\/[^/]+\/?$/.test(livekitUrl)){
    return respond({ok:false,error:"invalid_livekit_url"},503,origin);
  }
  const auth=createClient(sbUrl,anonKey,{
    auth:{persistSession:false,autoRefreshToken:false},
    global:{headers:{Authorization:`Bearer ${jwt}`}},
  });
  const {data:{user},error:userError}=await auth.auth.getUser(jwt);
  if(userError||!user)return respond({ok:false,error:"invalid_session"},401,origin);

  const admin=createClient(sbUrl,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:lesson,error:lessonError}=await admin.from("lessons")
    .select("id,teacher_id,student_id,is_group,status,scheduled_at,duration_minutes,started_at")
    .eq("id",lessonId).maybeSingle();
  if(lessonError||!lesson||!lesson.is_group){
    return respond({ok:false,error:"group_lesson_not_found"},404,origin);
  }
  const {data:teacher}=await admin.from("teachers").select("id,access_enabled")
    .eq("id",lesson.teacher_id).maybeSingle();
  if(!teacher||teacher.access_enabled===false){
    return respond({ok:false,error:"teacher_inactive"},403,origin);
  }

  const isTeacher=user.id===lesson.teacher_id;
  let identity="";
  let displayName="";
  if(isTeacher){
    identity=`teacher:${lesson.teacher_id}`;
    displayName="Преподаватель";
  }else{
    const token=String(input.accessToken||"").trim();
    if(token.length<24||token.length>256)return respond({ok:false,error:"student_access_required"},403,origin);
    const {data:session}=await admin.from("student_sessions")
      .select("student_id").eq("auth_user_id",user.id).maybeSingle();
    if(!session)return respond({ok:false,error:"student_session_required"},403,origin);
    const {data:student}=await admin.from("students")
      .select("id,teacher_id,active,access_token")
      .eq("id",session.student_id).maybeSingle();
    if(!student||student.active===false||student.teacher_id!==lesson.teacher_id||
       student.access_token!==token){
      return respond({ok:false,error:"student_access_denied"},403,origin);
    }
    const {data:participants,error:participantsError}=await admin.from("lesson_participants")
      .select("student_id,added_at").eq("lesson_id",lessonId).order("added_at");
    if(participantsError)return respond({ok:false,error:"roster_unavailable"},503,origin);
    const invited=(participants||[]).some(p=>p.student_id===student.id);
    if(student.id!==lesson.student_id&&!invited){
      return respond({ok:false,error:"not_invited"},403,origin);
    }
    if((participants||[]).length>6)return respond({ok:false,error:"group_capacity_invalid"},409,origin);
    const index=student.id===lesson.student_id?0:
      (participants||[]).findIndex(p=>p.student_id===student.id)+1;
    identity=`student:${student.id}`;
    displayName=`Ученик ${index+1}`;
  }
  if(!isTeacher&&action!=="join")return respond({ok:false,error:"teacher_only"},403,origin);
  // A production-domain pilot is allowed ONLY for explicitly approved
  // lesson IDs. Empty/missing list means the group video is OFF.
  // Never rely on the client query parameter for access control.
  const allowedPilotLessons=new Set(
    (Deno.env.get("LIVEKIT_PILOT_LESSON_IDS")||"")
      .split(",").map(value=>value.trim()).filter(value=>uuid.test(value))
  );
  if(!allowedPilotLessons.has(lessonId)){
    return respond({ok:false,error:"group_video_pilot_disabled_for_lesson"},403,origin);
  }
  if(action==="join"){
    const now=Date.now();
    const planned=lesson.scheduled_at?new Date(lesson.scheduled_at).getTime():NaN;
    if(lesson.status!=="in_progress"){
      if(lesson.status!=="assigned"||!Number.isFinite(planned)||
        now<planned-15*60*1000||now>planned+(Number(lesson.duration_minutes)||60)*60*1000+60*60*1000)
        return respond({ok:false,error:"lesson_not_joinable"},409,origin);
    }
  }

  const api=new LiveKitAPI({
    host:livekitUrl.replace(/^wss:/,"https:"),
    apiKey,secret:apiSecret,
  });
  const room=roomName(lessonId);
  try{
    if(action==="end"){
      try{await api.room.deleteRoom(room)}catch(e){
        // No participants / room already gone is an idempotent success.
        const message=String(e instanceof Error?e.message:e);
        if(!/not found|does not exist|404/i.test(message))throw e;
      }
      return respond({ok:true,closed:true},200,origin);
    }
    if(action==="kick"){
      const sid=String(input.studentId||"");
      if(!uuid.test(sid))return respond({ok:false,error:"invalid_student_id"},400,origin);
      const {data:member}=await admin.from("lesson_participants")
        .select("student_id").eq("lesson_id",lessonId).eq("student_id",sid).maybeSingle();
      if(!member&&sid!==lesson.student_id){
        // Can still kick a removed student: the identity is exact and the
        // teacher owns this lesson. Required for realtime access revocation.
      }
      try{await api.room.removeParticipant(room,`student:${sid}`)}catch(e){
        const message=String(e instanceof Error?e.message:e);
        if(!/not found|does not exist|404/i.test(message))throw e;
      }
      return respond({ok:true,kicked:true},200,origin);
    }
    // Ensure the SFU, not the browser, enforces an eight-person room cap.
    const existing=await api.room.listRooms([room]);
    if(existing.length===0){
      try{await api.room.createRoom({name:room,maxParticipants:8,emptyTimeout:600})}
      catch(e){
        const current=await api.room.listRooms([room]);
        if(current.length===0)throw e; // creation failed for another reason
      }
    }
    const [activeRoom]=await api.room.listRooms([room]);
    if(!activeRoom||activeRoom.maxParticipants!==8){
      return respond({ok:false,error:"room_capacity_misconfigured"},503,origin);
    }
    const token=new AccessToken(apiKey,apiSecret,{
      identity,name:displayName,ttl:"2m",
    });
    token.addGrant({
      roomJoin:true,room,
      canPublish:true,canSubscribe:true,canPublishData:false,
      roomAdmin:false,
    });
    return respond({
      ok:true,serverUrl:livekitUrl,token:await token.toJwt(),
      identity,displayName,maxParticipants:8,
    },200,origin);
  }catch(e){
    console.error("[group-video-token] server operation failed",String(e));
    return respond({ok:false,error:"video_server_unavailable"},503,origin);
  }
});
