import { createClient } from "npm:@supabase/supabase-js@2.75.0";

// Encrypted AUTH ACCOUNT INVENTORY, not a backup of auth.users tables!
// This ADMIN API does not expose password hashes, sessions, MFA or full
// managed Auth schema. No users are created, updated, or deleted.
// Private Drive only; no plaintext personal data in responses/logs.
const ENC=new TextEncoder(),DEC=new TextDecoder();
const MAGIC=ENC.encode("MATHAUTH1");
const MAX_USERS=10000;
function response(status:number,data:Record<string,unknown>){
  return Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
}
function join(...arrays:Uint8Array[]){
  const out=new Uint8Array(arrays.reduce((n,a)=>n+a.length,0));
  let j=0;for(const x of arrays){out.set(x,j);j+=x.length;}
  return out;
}
async function sha(text:string){
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",ENC.encode(text)));
  return [...digest].map(n=>n.toString(16).padStart(2,"0")).join("");
}
async function key(){
  const raw=Deno.env.get("BACKUP_ENCRYPTION_KEY_B64")||"";
  const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
  if(bytes.length!==32)throw Error("auth_inventory_key_invalid");
  return crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
}
async function encrypt(payload:string,secret:CryptoKey){
  const gzip=new Uint8Array(await new Response(
    new Blob([ENC.encode(payload)]).stream().pipeThrough(new CompressionStream("gzip"))
  ).arrayBuffer());
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},secret,gzip));
  return join(MAGIC,iv,ct);
}
async function decrypt(raw:Uint8Array,secret:CryptoKey){
  if(raw.length<MAGIC.length+12+16||
     !MAGIC.every((n,i)=>n===raw[i]))throw Error("auth_inventory_header_invalid");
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
  if(!result.ok)throw Error("auth_drive_token_failed:"+result.status);
  const json=await result.json();
  if(!json.access_token)throw Error("auth_drive_token_missing");
  return json.access_token as string;
}
async function createFolder(root:string,token:string){
  const r=await fetch("https://www.googleapis.com/drive/v3/files?fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"application/json"},
    body:JSON.stringify({name:"mathroom-auth-account-inventory-"+
      new Date().toISOString().replace(/[:.]/g,"-"),
      parents:[root],mimeType:"application/vnd.google-apps.folder"})
  });
  if(!r.ok)throw Error("auth_drive_folder_failed:"+r.status);
  const result=await r.json();
  if(!result.id)throw Error("auth_drive_folder_id_missing");
  return result.id as string;
}
async function upload(folder:string,data:Uint8Array,token:string){
  const boundary="auth_"+crypto.randomUUID().replace(/-/g,"");
  const header=ENC.encode("--"+boundary+
    "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+
    JSON.stringify({name:"auth-account-inventory.json.gz.aes",parents:[folder],
      mimeType:"application/octet-stream"})+
    "\r\n--"+boundary+"\r\nContent-Type: application/octet-stream\r\n\r\n");
  const body=join(header,data,ENC.encode("\r\n--"+boundary+"--"));
  const r=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"multipart/related; boundary="+boundary},body
  });
  if(!r.ok)throw Error("auth_drive_upload_failed:"+r.status);
  const result=await r.json();
  if(!result.id)throw Error("auth_drive_file_missing");
  return result.id as string;
}
async function download(id:string,token:string){
  const r=await fetch("https://www.googleapis.com/drive/v3/files/"+
    encodeURIComponent(id)+"?alt=media",{headers:{Authorization:"Bearer "+token}});
  if(!r.ok)throw Error("auth_drive_download_failed:"+r.status);
  return new Uint8Array(await r.arrayBuffer());
}
Deno.serve(async req=>{
  if(req.method!=="POST")return response(405,{ok:false,error:"method_not_allowed"});
  const secret=Deno.env.get("BACKUP_CRON_SECRET")||"";
  if(!secret||req.headers.get("x-backup-secret")!==secret)
    return response(403,{ok:false,error:"forbidden"});
  try{
    const url=Deno.env.get("SUPABASE_URL"),serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!url||!serviceKey)throw Error("auth_service_env_missing");
    const client=createClient(url,serviceKey,{
      auth:{persistSession:false,autoRefreshToken:false}
    });
    const accounts=[];
    for(let page=1;page<=50;page++){
      const {data,error}=await client.auth.admin.listUsers({page,perPage:200});
      if(error)throw Error("admin_users_list_failed");
      const users=data?.users||[];
      for(const u of users){
        accounts.push({
          id:u.id,email:u.email||null,phone:u.phone||null,
          created_at:u.created_at,updated_at:u.updated_at||null,
          email_confirmed_at:u.email_confirmed_at||null,
          phone_confirmed_at:u.phone_confirmed_at||null,
          last_sign_in_at:u.last_sign_in_at||null,
          app_metadata:u.app_metadata||{},
          user_metadata:u.user_metadata||{},
          identities:(u.identities||[]).map(i=>({
            identity_id:i.id,provider:i.provider,
            provider_id:i.provider_id||null,
            created_at:i.created_at||null
          }))
        });
      }
      if(accounts.length>MAX_USERS)throw Error("auth_inventory_limit_exceeded");
      if(users.length<200)break;
    }
    const ids=new Set(accounts.map(x=>x.id));
    if(ids.size!==accounts.length||!accounts.length)
      throw Error("auth_accounts_duplicate_or_empty");
    const payload=JSON.stringify({
      scope:"mathroom-auth-admin-account-inventory",version:1,
      source_project_ref:"zuemhjhcgxzjivxvucbp",
      created_at:new Date().toISOString(),accounts,
      limitations:[
        "Admin listUsers is NOT a backup of auth.users or auth schema.",
        "Password hashes, sessions, refresh tokens, MFA and provider config are NOT included.",
        "This file cannot restore passwords or authenticate users by itself.",
        "Do not replace a real pg_dump of auth schemas with this index."
      ]
    });
    const backupRun=crypto.randomUUID();
    const {error:insert}=await client.from("backup_runs").insert({
      run_id:backupRun,started_at:new Date().toISOString(),
      status:"running",phase:"auth_user_index_v1_verifying"
    });
    if(insert)throw Error("auth_backup_run_insert_failed");
    try{
      const root=Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
      if(!root)throw Error("auth_backup_drive_root_missing");
      const [token,secretKey]=await Promise.all([bearer(),key()]);
      const folder=await createFolder(root,token);
      const file=await upload(folder,await encrypt(payload,secretKey),token);
      const restored=await decrypt(await download(file,token),secretKey);
      if(await sha(payload)!==await sha(restored))
        throw Error("auth_inventory_checksum_mismatch");
      const parsed=JSON.parse(restored);
      if(parsed.accounts.length!==accounts.length)
        throw Error("auth_inventory_count_mismatch");
      const {error:update}=await client.from("backup_runs").update({
        status:"success",phase:"auth_user_index_v1_verified",
        finished_at:new Date().toISOString(),drive_folder_id:folder,
        manifest_file_id:file,rows_count:accounts.length,
        database_sha256:await sha(payload),last_progress_at:new Date().toISOString()
      }).eq("run_id",backupRun);
      if(update)throw Error("auth_inventory_status_update_failed");
      return response(200,{ok:true,encrypted_account_inventory_verified:true,
        users:accounts.length,includes_password_hashes:false,
        includes_sessions:false,full_auth_restore_possible:false});
    }catch(error){
      await client.from("backup_runs").update({
        phase:"auth_user_index_v1_failed",status:"failed",
        error:error instanceof Error?error.message:"unexpected",
        finished_at:new Date().toISOString()
      }).eq("run_id",backupRun);
      throw error;
    }
  }catch(error){
    console.error("[auth-user-index] failed",error instanceof Error?error.message:"unexpected");
    return response(503,{ok:false,error:"auth_user_inventory_failed"});
  }
});
