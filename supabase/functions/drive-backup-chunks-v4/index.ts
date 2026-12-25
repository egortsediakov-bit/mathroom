import { createClient } from "npm:@supabase/supabase-js@2.75.0";

// v4 experimental; private Drive, encrypted per page, resumable via backup_runs.
// This is a data-only logical export, not pg_dump, an MVCC snapshot, or a full
// restore of auth/storage/schema. It never writes application tables.
// Each invocation exports ONE page, so Free-plan memory/time is bounded.

const PAGE=150;
const rawTableSpec=[
  "assignment_help_progress:student_id,assignment_kind,assignment_id,item_id",
  "board_pages:id","board_templates:id","crm_trial_sync_state:lead_id",
  "exercises:id","homework_attempts:id","homework_items:id","homeworks:id",
  "lesson_board_versions:id","lesson_events:id","lesson_live_state:lesson_id",
  "lesson_plans:id","lesson_queue_items:id",
  "lesson_recurrence_exceptions:series_id,occurrence_at",
  "lesson_recurrence_rules:id","lesson_reports:id","lesson_templates:id",
  "lessons:id","parent_reports:id","saved_task_sets:id",
  "shared_materials:id","student_alert_snoozes:id","student_goals:id",
  "student_learning_roadmaps:id","student_lesson_checkins:id",
  "student_progress_snapshots:id","student_questions:id",
  "student_readiness_targets:id","student_resources:id",
  "student_review_items:id","student_schedule_requests:id",
  "student_sessions:auth_user_id","student_target_trajectories:id",
  "student_topic_mastery:id","students:id","task_bank_items:id",
  "task_bank_runs:id","task_bank_sources:id","task_bank_topic_pages:id",
  "task_candidate_checks:id","task_candidates:id","task_generation_jobs:id",
  "task_relations:id","task_set_recipes:id","task_supply_settings:teacher_id",
  "teacher_access_audit:id","teacher_textbook_library:teacher_id,textbook_id",
  "teacher_video_settings:teacher_id","teachers:id","test_items:id","tests:id",
  "textbook_topic_links:id","textbooks:id","topics:id",
  "webrtc_rendezvous:lesson_id","webrtc_signals:id"
];
const TABLES=rawTableSpec.map(line=>{
  const [name,keys]=line.split(":");
  return {name,keys:keys.split(",")};
});
// Backup bookkeeping tables are deliberately omitted because they contain
// operational Drive file IDs; they are not application data.
const SMOKE=TABLES.filter(t=>
  ["teachers","students","lessons","board_pages"].includes(t.name));
const ENC=new TextEncoder(), DEC=new TextDecoder();
const MAGIC=ENC.encode("MATHCHNK4");
const PFX="v4";
const BASE="https://www.googleapis.com";
function answer(status:number,data:Record<string,unknown>){
  return Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
}
function adminClient(){
  const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!key)throw Error("supabase_env_unavailable");
  return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
}
function join(...arrays:Uint8Array[]){
  const n=arrays.reduce((x,a)=>x+a.length,0);
  const out=new Uint8Array(n);let i=0;
  for(const a of arrays){out.set(a,i);i+=a.length;}
  return out;
}
async function sha256(data:string|Uint8Array){
  const raw=typeof data==="string"?ENC.encode(data):data;
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",raw));
  return [...digest].map(v=>v.toString(16).padStart(2,"0")).join("");
}
async function encryptKey(){
  const value=Deno.env.get("BACKUP_ENCRYPTION_KEY_B64")||"";
  let bytes:Uint8Array;
  try {bytes=Uint8Array.from(atob(value),v=>v.charCodeAt(0));}
  catch {throw Error("encryption_key_invalid");}
  if(bytes.length!==32)throw Error("encryption_key_invalid");
  return crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
}
async function encodePayload(payload:unknown,key:CryptoKey){
  const text=JSON.stringify(payload);
  const gz=new Uint8Array(await new Response(
    new Blob([ENC.encode(text)]).stream().pipeThrough(new CompressionStream("gzip"))
  ).arrayBuffer());
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,gz));
  return {bytes:join(MAGIC,iv,ct),sha:await sha256(text)};
}
async function decodePayload(bytes:Uint8Array,key:CryptoKey){
  if(bytes.length<=MAGIC.length+12+16 ||
    !MAGIC.every((v,i)=>bytes[i]===v))throw Error("archive_header_mismatch");
  const iv=bytes.slice(MAGIC.length,MAGIC.length+12);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv},
    key,bytes.slice(MAGIC.length+12));
  const gz=new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"));
  return DEC.decode(await new Response(gz).arrayBuffer());
}
async function googleToken(){
  const fields={
    client_id:Deno.env.get("GOOGLE_CLIENT_ID")||"",
    client_secret:Deno.env.get("GOOGLE_CLIENT_SECRET")||"",
    refresh_token:Deno.env.get("GOOGLE_REFRESH_TOKEN")||"",
    grant_type:"refresh_token"
  };
  if(!fields.client_id||!fields.client_secret||!fields.refresh_token)
    throw Error("drive_credentials_missing");
  const r=await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams(fields)
  });
  if(!r.ok)throw Error("drive_token_failed:"+r.status);
  const json=await r.json();
  if(!json.access_token)throw Error("drive_token_unavailable");
  return json.access_token as string;
}
async function createFolder(root:string,token:string,mode:string){
  const r=await fetch(BASE+"/drive/v3/files?fields=id",{
    method:"POST",headers:{"Authorization":"Bearer "+token,
      "Content-Type":"application/json"},
    body:JSON.stringify({name:"mathroom-v4-"+mode+"-"+new Date().toISOString().replace(/[:.]/g,"-"),
      parents:[root],mimeType:"application/vnd.google-apps.folder"})
  });
  if(!r.ok)throw Error("drive_folder_failed:"+r.status);
  const result=await r.json();
  if(!result.id)throw Error("drive_folder_missing");
  return result.id as string;
}
type DriveFile={id:string;name:string;appProperties?:Record<string,string>};
async function listDrive(folder:string,token:string,name?:string){
  const files:DriveFile[]=[];let page:string|undefined;
  do{
    const q="'"+folder.replace(/'/g,"\\'")+"' in parents and trashed = false"+
      (name?" and name = '"+name.replace(/'/g,"\\'")+"'":"");
    const u=new URL(BASE+"/drive/v3/files");
    u.searchParams.set("q",q);
    u.searchParams.set("fields","nextPageToken,files(id,name,appProperties)");
    u.searchParams.set("pageSize","1000");
    if(page)u.searchParams.set("pageToken",page);
    const r=await fetch(u,{headers:{Authorization:"Bearer "+token}});
    if(!r.ok)throw Error("drive_list_failed:"+r.status);
    const data=await r.json();
    files.push(...(data.files||[]));
    page=data.nextPageToken;
  }while(page);
  return files;
}
async function upload(folder:string,name:string,data:Uint8Array,
   token:string,props:Record<string,string>){
  const boundary="mr4_"+crypto.randomUUID().replace(/-/g,"");
  const metadata={name,parents:[folder],
    mimeType:"application/octet-stream",appProperties:props};
  const head=ENC.encode("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+
    JSON.stringify(metadata)+"\r\n--"+boundary+
    "\r\nContent-Type: application/octet-stream\r\n\r\n");
  const body=join(head,data,ENC.encode("\r\n--"+boundary+"--"));
  const r=await fetch(BASE+"/upload/drive/v3/files?uploadType=multipart&fields=id,name,appProperties",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"multipart/related; boundary="+boundary},body
  });
  if(!r.ok)throw Error("drive_upload_failed:"+r.status);
  const result=await r.json();
  if(!result.id)throw Error("drive_file_id_missing");
  return result as DriveFile;
}
async function readFile(fileId:string,token:string){
  const r=await fetch(BASE+"/drive/v3/files/"+
    encodeURIComponent(fileId)+"?alt=media",{
    headers:{Authorization:"Bearer "+token}
  });
  if(!r.ok)throw Error("drive_download_failed:"+r.status);
  return new Uint8Array(await r.arrayBuffer());
}
async function verifiedFile(file:DriveFile,token:string,key:CryptoKey,
  sha:string,table:string,offset:number,count:number){
  const json=await decodePayload(await readFile(file.id,token),key);
  if(await sha256(json)!==sha)throw Error("archive_sha256_mismatch");
  const obj=JSON.parse(json);
  if(obj.scope!=="mathroom-v4-data"||obj.table!==table||
    obj.offset!==offset||obj.rows?.length!==count)
    throw Error("archive_content_mismatch");
}
function partName(table:string,offset:number){
  return "db-"+table+"-"+String(offset).padStart(7,"0")+".json.gz.aes";
}
async function patchRun(admin:ReturnType<typeof adminClient>,runId:string,
  expectedPhase:string,changes:Record<string,unknown>){
  const {data,error}=await admin.from("backup_runs")
    .update({...changes,last_progress_at:new Date().toISOString()})
    .eq("run_id",runId).eq("status","running").eq("phase",expectedPhase)
    .select("run_id");
  if(error)throw Error("backup_checkpoint_write_failed");
  if(data?.length!==1)throw Error("backup_checkpoint_conflict");
}
const phase=(mode:string,index:number,offset:number)=>
  PFX+":"+mode+":"+index+":"+offset;
function parsePhase(s:string){
  const m=/^v4:(smoke|full):(\d+):(\d+)$/.exec(s);
  if(!m)throw Error("invalid_backup_state");
  return {mode:m[1],index:Number(m[2]),offset:Number(m[3])};
}
async function start(admin:ReturnType<typeof adminClient>,mode:string){
  if(!["smoke","full"].includes(mode))return answer(400,{error:"invalid_mode"});
  const root=Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
  if(!root)throw Error("drive_parent_missing");
  const token=await googleToken();
  await encryptKey();
  const id=crypto.randomUUID();
  const folder=await createFolder(root,token,mode);
  const {error}=await admin.from("backup_runs").insert({
    run_id:id,status:"running",phase:phase(mode,0,0),
    drive_folder_id:folder,started_at:new Date().toISOString()
  });
  if(error)throw Error("backup_run_insert_failed");
  return answer(201,{ok:true,run_id:id,mode,complete:false,
    next_action:"step",tables:(mode==="smoke"?SMOKE:TABLES).length});
}
async function step(admin:ReturnType<typeof adminClient>,runId:string){
  const {data:run,error}=await admin.from("backup_runs").select("*")
    .eq("run_id",runId).maybeSingle();
  if(error||!run)return answer(404,{error:"run_not_found"});
  if(run.status==="success")return answer(200,{ok:true,complete:true,
    run_id:runId,phase:run.phase,rows:run.rows_count});
  if(run.status!=="running")return answer(409,{error:"run_not_running"});
  const {mode,index,offset}=parsePhase(run.phase);
  const tables=mode==="smoke"?SMOKE:TABLES;
  if(!run.drive_folder_id)throw Error("backup_folder_missing");
  const token=await googleToken(),key=await encryptKey();
  if(index>=tables.length){
    const files=await listDrive(run.drive_folder_id,token);
    const parts=files.filter(f=>f.appProperties?.scope==="v4-data" &&
      f.appProperties?.runId===runId);
    if(parts.length!==Number(run.iteration))throw Error("backup_part_count_mismatch");
    const manifest={
      format:"mathroom-v4-data-manifest",run_id:runId,mode,
      created_at:new Date().toISOString(),tables:tables.map(t=>t.name),
      parts:parts.map(f=>({
        file_id:f.id,name:f.name,table:f.appProperties?.table,
        offset:Number(f.appProperties?.offset),count:Number(f.appProperties?.count),
        sha256:f.appProperties?.sha256
      })).sort((a,b)=>a.table.localeCompare(b.table)||a.offset-b.offset),
      rows_count:Number(run.rows_count),parts_count:parts.length,
      warnings:["Public application data only: no DDL, roles, auth schema or Storage.",
        "Separate table/page reads are not a transactionally consistent snapshot.",
        "This is NOT a pg_dump or fully tested disaster-recovery backup."]
    };
    const blob=await encodePayload(manifest,key);
    const name="_V4_DATA_MANIFEST.json.gz.aes";
    const file=await upload(run.drive_folder_id,name,blob.bytes,token,
      {scope:"v4-manifest",runId,sha256:blob.sha});
    const recovered=await decodePayload(await readFile(file.id,token),key);
    if(await sha256(recovered)!==blob.sha)throw Error("manifest_verification_failed");
    await patchRun(admin,runId,run.phase,{
      status:"success",finished_at:new Date().toISOString(),
      phase:"v4_public_data_parts_verified",
      manifest_file_id:file.id,database_file_id:file.id,database_sha256:blob.sha
    });
    return answer(200,{ok:true,complete:true,run_id:runId,
      tables:tables.length,parts:parts.length,rows:Number(run.rows_count),
      scope:"public_application_data_only"});
  }
  const table=tables[index];
  let query=admin.from(table.name).select("*");
  for(const keyname of table.keys)query=query.order(keyname,{ascending:true});
  const {data,error:readError}=await query.range(offset,offset+PAGE-1);
  if(readError)throw Error("table_read_failed:"+table.name+":"+readError.code);
  const rows=data||[];
  if(rows.length===0){
    await patchRun(admin,runId,run.phase,{
      phase:phase(mode,index+1,0),tables_count:index+1,error:null
    });
    return answer(202,{ok:true,complete:false,table:table.name,table_done:true});
  }
  const name=partName(table.name,offset);
  const existing=await listDrive(run.drive_folder_id,token,name);
  const payload={
    scope:"mathroom-v4-data",version:4,run_id:runId,
    table:table.name,keys:table.keys,offset,rows
  };
  const enc=await encodePayload(payload,key);
  const props={scope:"v4-data",runId,table:table.name,
    offset:String(offset),count:String(rows.length),sha256:enc.sha};
  const file=existing.length?
    existing.find(f=>f.appProperties?.sha256===enc.sha):
    await upload(run.drive_folder_id,name,enc.bytes,token,props);
  if(!file)throw Error("existing_page_differs_from_current_data");
  await verifiedFile(file,token,key,enc.sha,table.name,offset,rows.length);
  const tableDone=rows.length<PAGE;
  await patchRun(admin,runId,run.phase,{
    phase:phase(mode,tableDone?index+1:index,tableDone?0:offset+rows.length),
    iteration:Number(run.iteration)+1,
    rows_count:Number(run.rows_count)+rows.length,
    tables_count:index+(tableDone?1:0),error:null
  });
  return answer(202,{ok:true,complete:false,table:table.name,
    page_rows:rows.length,table_done:tableDone,
    total_rows:Number(run.rows_count)+rows.length});
}
Deno.serve(async(req:Request)=>{
  if(req.method!=="POST")return answer(405,{error:"method_not_allowed"});
  const secret=Deno.env.get("BACKUP_CRON_SECRET")||"";
  if(!secret||req.headers.get("x-backup-secret")!==secret)
    return answer(403,{error:"forbidden"});
  try{
    const body=await req.json();
    const admin=adminClient();
    if(body?.action==="start")return await start(admin,String(body.mode||"smoke"));
    if(body?.action==="step"&&
      /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(String(body.run_id||"")))
      return await step(admin,String(body.run_id));
    return answer(400,{error:"invalid_action"});
  }catch(e){
    // No data or secrets in error responses. Errors remain retryable and
    // are not falsely marked as a completed backup.
    console.error("[drive-backup-chunks-v4]",
      e instanceof Error?e.message:"unexpected_error");
    return answer(503,{ok:false,error:"backup_step_failed"});
  }
});
