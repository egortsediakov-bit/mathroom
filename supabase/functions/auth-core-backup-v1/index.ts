import { createClient } from "npm:@supabase/supabase-js@2.75.0";

// Private encrypted auth.users + auth.identities + MFA/SSO data-only snapshot.
// The encrypted_password values are sensitive and are NEVER logged or returned.
// NOT a pg_dump or entire Auth schema. No active sessions, refresh tokens,
// one-time auth tokens, or provider/server signing keys are included.
const ENC=new TextEncoder(),DEC=new TextDecoder();
const MAGIC=ENC.encode("MATHACOR1");
const MAX_BODY_BYTES=3*1024*1024;
function response(status:number,data:Record<string,unknown>){
  return Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
}
function join(...arrays:Uint8Array[]){
  const out=new Uint8Array(arrays.reduce((n,a)=>n+a.length,0));
  let i=0;for(const x of arrays){out.set(x,i);i+=x.length;}
  return out;
}
async function sha(text:string){
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",ENC.encode(text)));
  return [...digest].map(n=>n.toString(16).padStart(2,"0")).join("");
}
async function key(){
  const raw=Deno.env.get("BACKUP_ENCRYPTION_KEY_B64")||"";
  const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
  if(bytes.length!==32)throw Error("encryption_key_invalid");
  return crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
}
async function encode(source:string,secret:CryptoKey){
  const gz=new Uint8Array(await new Response(
    new Blob([ENC.encode(source)]).stream().pipeThrough(new CompressionStream("gzip"))
  ).arrayBuffer());
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},secret,gz));
  return join(MAGIC,iv,ct);
}
async function decode(raw:Uint8Array,secret:CryptoKey){
  if(raw.length<MAGIC.length+12+16||
     !MAGIC.every((n,i)=>n===raw[i]))throw Error("archive_header_invalid");
  const iv=raw.slice(MAGIC.length,MAGIC.length+12);
  const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv},
    secret,raw.slice(MAGIC.length+12));
  return DEC.decode(await new Response(new Blob([bytes])
    .stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
async function bearer(){
  const params=new URLSearchParams({
    client_id:Deno.env.get("GOOGLE_CLIENT_ID")||"",
    client_secret:Deno.env.get("GOOGLE_CLIENT_SECRET")||"",
    refresh_token:Deno.env.get("GOOGLE_REFRESH_TOKEN")||"",
    grant_type:"refresh_token"
  });
  const result=await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:params
  });
  if(!result.ok)throw Error("drive_auth_failed:"+result.status);
  const json=await result.json();
  if(!json.access_token)throw Error("drive_token_missing");
  return json.access_token as string;
}
async function folder(root:string,token:string){
  const r=await fetch("https://www.googleapis.com/drive/v3/files?fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"application/json"},
    body:JSON.stringify({name:"mathroom-auth-core-sensitive-"+
      new Date().toISOString().replace(/[:.]/g,"-"),
      parents:[root],mimeType:"application/vnd.google-apps.folder"})
  });
  if(!r.ok)throw Error("drive_folder_failed:"+r.status);
  const obj=await r.json();if(!obj.id)throw Error("drive_folder_id_missing");
  return obj.id as string;
}
async function upload(folder:string,data:Uint8Array,token:string){
  const boundary="autcore_"+crypto.randomUUID().replace(/-/g,"");
  const head=ENC.encode("--"+boundary+
    "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+
    JSON.stringify({name:"auth-core-rows.json.gz.aes",parents:[folder],
      mimeType:"application/octet-stream"})+
    "\r\n--"+boundary+"\r\nContent-Type: application/octet-stream\r\n\r\n");
  const body=join(head,data,ENC.encode("\r\n--"+boundary+"--"));
  const r=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"multipart/related; boundary="+boundary},body
  });
  if(!r.ok)throw Error("drive_upload_failed:"+r.status);
  const obj=await r.json();if(!obj.id)throw Error("drive_file_id_missing");
  return obj.id as string;
}
async function download(id:string,token:string){
  const r=await fetch("https://www.googleapis.com/drive/v3/files/"+
    encodeURIComponent(id)+"?alt=media",{
    headers:{Authorization:"Bearer "+token}
  });
  if(!r.ok)throw Error("drive_download_failed:"+r.status);
  return new Uint8Array(await r.arrayBuffer());
}
Deno.serve(async req=>{
  if(req.method!=="POST")return response(405,{ok:false,error:"method_not_allowed"});
  const credential=Deno.env.get("BACKUP_CRON_SECRET")||"";
  if(!credential||req.headers.get("x-backup-secret")!==credential)
    return response(403,{ok:false,error:"forbidden"});
  try{
    if(Number(req.headers.get("content-length")||"0")>MAX_BODY_BYTES)
      return response(413,{ok:false,error:"payload_too_large"});
    const input=await req.json();
    const snapshot=input?.snapshot;
    if(snapshot?.format!=="mathroom-auth-core-v1"||
      !Array.isArray(snapshot.users)||!snapshot.users.length||
      !Array.isArray(snapshot.identities)||
      !Array.isArray(snapshot.mfa_factors)||
      !Array.isArray(snapshot.sso_providers)||
      !Array.isArray(snapshot.sso_domains))
      return response(400,{ok:false,error:"invalid_auth_core_snapshot"});
    if(snapshot.users.length>10000||snapshot.identities.length>20000)
      return response(413,{ok:false,error:"auth_core_snapshot_too_large"});
    const ids=new Set(snapshot.users.map((u:{id:string})=>u.id));
    if(ids.size!==snapshot.users.length||!snapshot.identities.every(
      (i:{user_id:string})=>ids.has(i.user_id)))
      return response(400,{ok:false,error:"auth_core_references_inconsistent"});
    const source=JSON.stringify({
      scope:"mathroom-auth-core-sensitive",version:1,
      source_project_ref:"zuemhjhcgxzjivxvucbp",
      created_at:new Date().toISOString(),snapshot,
      limitations:[
        "Sensitive password hashes included: keep this AES-256-GCM archive private.",
        "No user sessions/refresh tokens or one-time confirmation/recovery tokens.",
        "Not a complete Auth schema dump or tested credential restoration.",
        "Auth settings, JWT signing keys and provider config require separate recovery.",
        "Never use this snapshot to modify live auth.users directly."
      ]
    });
    if(ENC.encode(source).length>MAX_BODY_BYTES)
      return response(413,{ok:false,error:"auth_snapshot_too_large"});
    const client=createClient(Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      {auth:{persistSession:false,autoRefreshToken:false}});
    const runId=crypto.randomUUID();
    const {error:insert}=await client.from("backup_runs").insert({
      run_id:runId,started_at:new Date().toISOString(),
      status:"running",phase:"auth_core_v1_verifying"
    });
    if(insert)throw Error("auth_core_run_insert_failed");
    try{
      const root=Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
      if(!root)throw Error("drive_root_missing");
      const [token,secretKey]=await Promise.all([bearer(),key()]);
      const folderId=await folder(root,token);
      const fileId=await upload(folderId,await encode(source,secretKey),token);
      const verified=await decode(await download(fileId,token),secretKey);
      if(await sha(verified)!==await sha(source))
        throw Error("auth_core_sha256_mismatch");
      const parsed=JSON.parse(verified);
      if(parsed.snapshot.users.length!==snapshot.users.length||
         parsed.snapshot.identities.length!==snapshot.identities.length)
        throw Error("auth_core_row_count_mismatch");
      const {error:update}=await client.from("backup_runs").update({
        phase:"auth_core_v1_verified",status:"success",
        finished_at:new Date().toISOString(),drive_folder_id:folderId,
        manifest_file_id:fileId,database_sha256:await sha(source),
        rows_count:snapshot.users.length+snapshot.identities.length,
        tables_count:5,last_progress_at:new Date().toISOString()
      }).eq("run_id",runId);
      if(update)throw Error("auth_core_run_update_failed");
      return response(200,{ok:true,encrypted_auth_core_verified:true,
        users:snapshot.users.length,identities:snapshot.identities.length,
        mfa_factors:snapshot.mfa_factors.length,
        sso_providers:snapshot.sso_providers.length,
        password_hashes_preserved:true,full_auth_restore_verified:false});
    }catch(error){
      await client.from("backup_runs").update({
        phase:"auth_core_v1_failed",status:"failed",
        error:error instanceof Error?error.message:"unexpected",
        finished_at:new Date().toISOString()
      }).eq("run_id",runId);
      throw error;
    }
  }catch(error){
    // No personal or credential data in logs or HTTP responses.
    console.error("[auth-core-encrypted-backup] failure",
      error instanceof Error?error.message:"unexpected");
    return response(503,{ok:false,error:"auth_core_backup_failed"});
  }
});
