import { createClient } from "npm:@supabase/supabase-js@2.75.0";

// A scoped, non-destructive encrypted safety export for the group-lesson pilot.
// This is NOT a pg_dump or a whole-project disaster-recovery backup.
// It never deletes records, changes lessons or touches Storage objects.
const TABLE_KEYS = {
  teachers:["id"], students:["id"], student_sessions:["auth_user_id"],
  lessons:["id"], board_pages:["id"], lesson_board_versions:["id"],
  lesson_live_state:["lesson_id"], lesson_events:["id"],
  lesson_queue_items:["id"], lesson_recurrence_rules:["id"],
  lesson_recurrence_exceptions:["series_id","occurrence_at"]
};
const enc=new TextEncoder();
const dec=new TextDecoder();
function concat(...xs) {
  const size=xs.reduce((n,x)=>n+x.length,0);
  const out=new Uint8Array(size);
  let offset=0;
  for(const x of xs){out.set(x,offset);offset+=x.length;}
  return out;
}
async function hash(data) {
  const bytes=typeof data==="string"?enc.encode(data):data;
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  return [...digest].map(n=>n.toString(16).padStart(2,"0")).join("");
}
async function encryptionKey() {
  const input=Deno.env.get("BACKUP_ENCRYPTION_KEY_B64")||"";
  const raw=Uint8Array.from(atob(input),c=>c.charCodeAt(0));
  if(raw.length!==32)throw Error("encryption_key_unavailable");
  return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);
}
async function exportRows(admin,table,keys) {
  const collected=[];
  for(let offset=0;offset<100000;offset+=500) {
    let q=admin.from(table).select("*");
    for(const key of keys)q=q.order(key,{ascending:true});
    const {data,error}=await q.range(offset,offset+499);
    if(error)throw Error("read_failed:"+table+":"+error.code);
    collected.push(...(data||[]));
    if((data||[]).length<500)return collected;
  }
  throw Error("table_export_too_large:"+table);
}
async function googleToken() {
  const fields={
    client_id:Deno.env.get("GOOGLE_CLIENT_ID")||"",
    client_secret:Deno.env.get("GOOGLE_CLIENT_SECRET")||"",
    refresh_token:Deno.env.get("GOOGLE_REFRESH_TOKEN")||"",
    grant_type:"refresh_token"
  };
  if(!fields.client_id||!fields.client_secret||!fields.refresh_token)throw Error("google_credentials_missing");
  const r=await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams(fields)
  });
  if(!r.ok)throw Error("google_token_failed:"+r.status);
  const body=await r.json();
  if(!body.access_token)throw Error("google_token_missing");
  return body.access_token;
}
async function createFolder(parent,token) {
  const r=await fetch("https://www.googleapis.com/drive/v3/files?fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
    body:JSON.stringify({name:"mathroom-group-preflight-"+new Date().toISOString().replace(/[:.]/g,"-"),
      parents:[parent],mimeType:"application/vnd.google-apps.folder"})
  });
  if(!r.ok)throw Error("drive_folder_failed:"+r.status);
  const result=await r.json();
  if(!result.id)throw Error("drive_folder_missing_id");
  return result.id;
}
async function uploadFile(body,name,folderId,token,mime) {
  const boundary="mr"+crypto.randomUUID().replace(/-/g,"");
  const type=mime||"application/octet-stream";
  const head=enc.encode("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+
    JSON.stringify({name,parents:[folderId],mimeType:type})+"\r\n"+
    "--"+boundary+"\r\nContent-Type: "+type+"\r\n\r\n");
  const tail=enc.encode("\r\n--"+boundary+"--");
  const r=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"multipart/related; boundary="+boundary},
    body:concat(head,body,tail)
  });
  if(!r.ok)throw Error("drive_upload_failed:"+r.status);
  const result=await r.json();
  if(!result.id)throw Error("drive_file_missing_id");
  return result.id;
}
async function verifyFile(fileId,token,secretKey,expectedHash) {
  const r=await fetch("https://www.googleapis.com/drive/v3/files/"+
    encodeURIComponent(fileId)+"?alt=media",{headers:{Authorization:"Bearer "+token}});
  if(!r.ok)throw Error("drive_verify_download_failed:"+r.status);
  const bytes=new Uint8Array(await r.arrayBuffer());
  const magic=enc.encode("MRGRPBACKUP1");
  if(bytes.length<magic.length+12+16||
     !magic.every((b,i)=>bytes[i]===b))throw Error("backup_bad_header");
  const iv=bytes.slice(magic.length,magic.length+12);
  const decrypted=await crypto.subtle.decrypt({name:"AES-GCM",iv},secretKey,
    bytes.slice(magic.length+12));
  const gunzipped=await new Response(new Blob([decrypted])
    .stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const raw=dec.decode(gunzipped);
  if(await hash(raw)!==expectedHash)throw Error("backup_integrity_failed");
  const parsed=JSON.parse(raw);
  if(parsed.scope!=="group-preflight-data"||!parsed.tables?.lessons||!parsed.tables?.students){
    throw Error("backup_payload_not_complete");
  }
  return parsed;
}
async function setRun(admin,id,fields) {
  const {error}=await admin.from("backup_runs").update(fields).eq("run_id",id);
  if(error)throw Error("run_record_update_failed");
}
async function executeBackup() {
  const id=crypto.randomUUID();
  const admin=createClient(Deno.env.get("SUPABASE_URL"),
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),{
      auth:{persistSession:false,autoRefreshToken:false}
    });
  const {error}=await admin.from("backup_runs").insert({
    run_id:id,status:"running",started_at:new Date().toISOString(),
    phase:"scoped_group_preflight_v1"
  });
  if(error)throw Error("backup_run_insert_failed");
  try {
    const parent=Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
    if(!parent)throw Error("drive_folder_secret_missing");
    const [token,key]=await Promise.all([googleToken(),encryptionKey()]);
    const folder=await createFolder(parent,token);
    await setRun(admin,id,{drive_folder_id:folder,last_progress_at:new Date().toISOString()});
    const tables={};
    const counts={};
    for(const [name,keys] of Object.entries(TABLE_KEYS)){
      const rows=await exportRows(admin,name,keys);
      tables[name]=rows;counts[name]=rows.length;
      await setRun(admin,id,{phase:"scoped_group_preflight_export_"+name,
        last_progress_at:new Date().toISOString(),tables_count:Object.keys(tables).length,
        rows_count:Object.values(counts).reduce((a,b)=>a+b,0)});
    }
    const original=JSON.stringify({
      scope:"group-preflight-data",format_version:1,project_ref:"zuemhjhcgxzjivxvucbp",
      created_at:new Date().toISOString(),run_id:id,counts,tables,
      notes:"Only 11 public tables. Not a complete PostgreSQL dump. No auth schema, no Storage, no SQL schema/roles/policies."
    });
    const plaintextHash=await hash(original);
    const zipped=new Uint8Array(await new Response(new Blob([enc.encode(original)])
      .stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,zipped));
    const encrypted=concat(enc.encode("MRGRPBACKUP1"),iv,cipher);
    const file=await uploadFile(encrypted,"group-lesson-tables.json.gz.aes",folder,token);
    await setRun(admin,id,{database_file_id:file,database_sha256:plaintextHash,
      phase:"scoped_group_preflight_verifying",last_progress_at:new Date().toISOString()});
    const verified=await verifyFile(file,token,key,plaintextHash);
    for(const [name,rows] of Object.entries(verified.tables)){
      if(rows.length!==counts[name])throw Error("verified_count_mismatch:"+name);
    }
    const marker=JSON.stringify({
      status:"scoped_backup_verified",run_id:id,created_at:new Date().toISOString(),
      database_file_id:file,sha256:plaintextHash,counts,
      limitations:["No auth.users or auth schema","No Storage objects","No SQL schema/DDL or grants",
        "Not a transactionally consistent pg_dump","Not a complete disaster-recovery backup"]
    },null,2);
    const manifest=await uploadFile(enc.encode(marker),"_SCOPED_SUCCESS.json",
      folder,token,"application/json");
    await setRun(admin,id,{status:"success",finished_at:new Date().toISOString(),
      database_file_id:file,manifest_file_id:manifest,phase:"scoped_group_preflight_verified",
      tables_count:Object.keys(tables).length,rows_count:Object.values(counts).reduce((a,b)=>a+b,0),
      error:null,last_progress_at:new Date().toISOString()});
    console.log("[group-preflight] scoped encrypted backup verified, run="+id);
  } catch(e) {
    const message=e instanceof Error?e.message:String(e);
    console.error("[group-preflight] failed, run="+id+", cause="+message);
    await setRun(admin,id,{status:"failed",finished_at:new Date().toISOString(),
      error:message,phase:"scoped_group_preflight_failed"});
  }
}
Deno.serve(async req=>{
  const secret=Deno.env.get("BACKUP_CRON_SECRET")||"";
  if(!secret||req.headers.get("x-backup-secret")!==secret)
    return new Response("Forbidden",{status:403});
  if(req.method!=="POST")return new Response("Method Not Allowed",{status:405});
  EdgeRuntime.waitUntil(executeBackup());
  return Response.json({ok:true,accepted:true,scope:"group-preflight-data",complete:false},
    {status:202,headers:{"Cache-Control":"no-store"}});
});
