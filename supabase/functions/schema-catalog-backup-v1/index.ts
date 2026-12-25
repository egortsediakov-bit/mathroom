// Separate encrypted snapshot of catalog metadata, NOT an executable pg_dump.
// The caller builds the catalog snapshot inside PostgreSQL (no app rows).
// Only an existing server-side x-backup-secret may invoke this endpoint.
// Contents remain encrypted in private Google Drive, never in GitHub/logs.
import { createClient } from "npm:@supabase/supabase-js@2.75.0";
const ENC=new TextEncoder(),DEC=new TextDecoder();
const MAGIC=ENC.encode("MATHSCHM1");
const MAX_BODY_BYTES=5*1024*1024;
function response(status:number,data:Record<string,unknown>){
  return Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
}
function concat(...xs:Uint8Array[]){
  const out=new Uint8Array(xs.reduce((n,x)=>n+x.length,0));
  let pos=0;for(const x of xs){out.set(x,pos);pos+=x.length;}
  return out;
}
async function hash(raw:string){
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",ENC.encode(raw)));
  return [...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function loadKey(){
  const raw=Deno.env.get("BACKUP_ENCRYPTION_KEY_B64")||"";
  const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
  if(bytes.length!==32)throw Error("schema_encryption_key_invalid");
  return crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
}
async function encode(s:string,key:CryptoKey){
  const compressed=new Uint8Array(await new Response(
    new Blob([ENC.encode(s)]).stream().pipeThrough(new CompressionStream("gzip"))
  ).arrayBuffer());
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,compressed));
  return concat(MAGIC,iv,ct);
}
async function decode(raw:Uint8Array,key:CryptoKey){
  if(raw.length<MAGIC.length+12+16||
    !MAGIC.every((v,i)=>raw[i]===v))throw Error("archive_header_invalid");
  const iv=raw.slice(MAGIC.length,MAGIC.length+12);
  const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv},key,raw.slice(MAGIC.length+12));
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
  const obj=await result.json();
  if(!obj.access_token)throw Error("drive_auth_token_missing");
  return obj.access_token as string;
}
async function folder(root:string,token:string){
  const res=await fetch("https://www.googleapis.com/drive/v3/files?fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"application/json"},
    body:JSON.stringify({name:"mathroom-schema-snapshot-"+
      new Date().toISOString().replace(/[:.]/g,"-"),
      parents:[root],mimeType:"application/vnd.google-apps.folder"})
  });
  if(!res.ok)throw Error("drive_folder_failed:"+res.status);
  const obj=await res.json();
  if(!obj.id)throw Error("drive_folder_missing");
  return obj.id as string;
}
async function upload(data:Uint8Array,folder:string,token:string){
  const boundary="schema_"+crypto.randomUUID().replace(/-/g,"");
  const head=ENC.encode("--"+boundary+
    "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+
    JSON.stringify({name:"postgresql-catalog.json.gz.aes",parents:[folder],
      mimeType:"application/octet-stream"})+
    "\r\n--"+boundary+"\r\nContent-Type: application/octet-stream\r\n\r\n");
  const body=concat(head,data,ENC.encode("\r\n--"+boundary+"--"));
  const res=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+token,
      "Content-Type":"multipart/related; boundary="+boundary},body
  });
  if(!res.ok)throw Error("drive_upload_failed:"+res.status);
  const obj=await res.json();
  if(!obj.id)throw Error("drive_upload_no_file_id");
  return obj.id as string;
}
async function readFile(fileId:string,token:string){
  const res=await fetch("https://www.googleapis.com/drive/v3/files/"+
    encodeURIComponent(fileId)+"?alt=media",{
    headers:{Authorization:"Bearer "+token}
  });
  if(!res.ok)throw Error("drive_read_failed:"+res.status);
  return new Uint8Array(await res.arrayBuffer());
}
Deno.serve(async req=>{
  if(req.method!=="POST")return response(405,{ok:false,error:"method_not_allowed"});
  const secret=Deno.env.get("BACKUP_CRON_SECRET")||"";
  if(!secret||req.headers.get("x-backup-secret")!==secret)
    return response(403,{ok:false,error:"forbidden"});
  try{
    const declared=Number(req.headers.get("content-length")||"0");
    if(declared>MAX_BODY_BYTES)return response(413,{ok:false,error:"payload_too_large"});
    const input=await req.json();
    const snapshot=input?.snapshot;
    if(snapshot?.format!=="mathroom-schema-catalog-v1"||
      !Array.isArray(snapshot.tables)||snapshot.tables.length<40||
      !Array.isArray(snapshot.functions)||!Array.isArray(snapshot.policies)||
      !Array.isArray(snapshot.constraints)||!Array.isArray(snapshot.triggers)||
      !Array.isArray(snapshot.indexes))
      return response(400,{ok:false,error:"invalid_schema_snapshot"});
    const source=JSON.stringify({
      scope:"public-schema-catalog",format_version:1,
      source_project_ref:"zuemhjhcgxzjivxvucbp",
      exported_at:new Date().toISOString(),snapshot,
      limitations:[
        "Catalog inventory; NOT executable or transaction-consistent pg_dump.",
        "Managed auth/storage schema internals and database role passwords NOT included.",
        "Catalog text and grants require manual DDL reconstruction and tested restore.",
        "No table data, auth users, Storage bytes or provider settings included."
      ]
    });
    if(ENC.encode(source).length>MAX_BODY_BYTES)
      return response(413,{ok:false,error:"snapshot_too_large"});
    const client=createClient(Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      {auth:{persistSession:false,autoRefreshToken:false}});
    const runId=crypto.randomUUID();
    const {error:insert}=await client.from("backup_runs").insert({
      run_id:runId,started_at:new Date().toISOString(),status:"running",
      phase:"schema_catalog_v1_verifying"
    });
    if(insert)throw Error("backup_run_insert_failed");
    try{
      const root=Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
      if(!root)throw Error("backup_drive_root_missing");
      const [token,key]=await Promise.all([bearer(),loadKey()]);
      const folderId=await folder(root,token);
      const encrypted=await encode(source,key);
      const fileId=await upload(encrypted,folderId,token);
      const restored=await decode(await readFile(fileId,token),key);
      if(await hash(restored)!==await hash(source))
        throw Error("archive_checksum_mismatch");
      const reconstructed=JSON.parse(restored);
      if(reconstructed.snapshot.tables.length!==snapshot.tables.length)
        throw Error("table_count_mismatch");
      const {error:update}=await client.from("backup_runs").update({
        phase:"schema_catalog_v1_verified",status:"success",
        finished_at:new Date().toISOString(),
        drive_folder_id:folderId,manifest_file_id:fileId,
        database_sha256:await hash(source),
        tables_count:snapshot.tables.length,last_progress_at:new Date().toISOString()
      }).eq("run_id",runId);
      if(update)throw Error("backup_run_update_failed");
      return response(200,{ok:true,encrypted_schema_catalog_verified:true,
        tables:snapshot.tables.length,functions:snapshot.functions.length,
        constraints:snapshot.constraints.length,indexes:snapshot.indexes.length,
        policies:snapshot.policies.length,triggers:snapshot.triggers.length,
        no_database_rows_exported:true,executable_pg_dump:false});
    }catch(error){
      await client.from("backup_runs").update({
        phase:"schema_catalog_v1_failed",status:"failed",
        error:error instanceof Error?error.message:"unexpected_error",
        finished_at:new Date().toISOString()
      }).eq("run_id",runId);
      throw error;
    }
  }catch(error){
    console.error("[schema-catalog-export] failed",error instanceof Error?error.message:"unknown");
    return response(503,{ok:false,error:"schema_export_failed"});
  }
});
