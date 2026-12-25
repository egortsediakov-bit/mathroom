import { createClient } from "npm:@supabase/supabase-js@2.75.0";

// Read-only encrypted Storage archive verifier: never returns object data,
// Drive IDs, credentials or filenames. It does NOT create or modify assets.
const MAX_BYTES=8*1024*1024;
const ENC=new TextEncoder();
const MAGIC=ENC.encode("MATHASST1");
function out(code:number,value:Record<string,unknown>){
  return Response.json(value,{status:code,headers:{"Cache-Control":"no-store"}});
}
async function sha256(data:Uint8Array){
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",data));
  return [...digest].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function googleToken(){
  const cfg={
    client_id:Deno.env.get("GOOGLE_CLIENT_ID")||"",
    client_secret:Deno.env.get("GOOGLE_CLIENT_SECRET")||"",
    refresh_token:Deno.env.get("GOOGLE_REFRESH_TOKEN")||"",
    grant_type:"refresh_token"
  };
  if(!cfg.client_id||!cfg.client_secret||!cfg.refresh_token)throw Error("drive_auth_missing");
  const res=await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams(cfg)
  });
  if(!res.ok)throw Error("drive_token_failed");
  return (await res.json()).access_token as string;
}
async function key(){
  const str=Deno.env.get("BACKUP_ENCRYPTION_KEY_B64")||"";
  const bytes=Uint8Array.from(atob(str),ch=>ch.charCodeAt(0));
  if(bytes.length!==32)throw Error("backup_key_invalid");
  return crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["decrypt"]);
}
Deno.serve(async req=>{
  if(req.method!=="POST")return out(405,{ok:false,error:"method_not_allowed"});
  const secret=Deno.env.get("BACKUP_CRON_SECRET")||"";
  if(!secret||req.headers.get("x-backup-secret")!==secret)
    return out(403,{ok:false,error:"forbidden"});
  try{
    const body=await req.json();
    const bucket=String(body?.bucket||"");
    const name=String(body?.object_name||"");
    if(!["board-assets","textbooks"].includes(bucket)||!name||name.length>500)
      return out(400,{ok:false,error:"invalid_target"});
    const admin=createClient(Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      {auth:{persistSession:false,autoRefreshToken:false}});
    const {data:record,error}=await admin.from("backup_storage_items")
      .select("object_size,raw_sha256,drive_file_id")
      .eq("bucket_id",bucket).eq("object_name",name).maybeSingle();
    if(error||!record?.drive_file_id||!record?.raw_sha256)
      return out(404,{ok:false,error:"archive_reference_not_found"});
    if(Number(record.object_size)>MAX_BYTES)
      return out(413,{ok:false,error:"object_over_test_limit"});
    const {data:live,error:liveError}=await admin.storage.from(bucket).download(name);
    if(liveError||!live)return out(404,{ok:false,error:"current_storage_object_unavailable"});
    const raw=new Uint8Array(await live.arrayBuffer());
    if(raw.length>MAX_BYTES)return out(413,{ok:false,error:"object_over_test_limit"});
    const liveHash=await sha256(raw);
    if(liveHash!==record.raw_sha256||
      raw.length!==Number(record.object_size))
      return out(409,{ok:false,error:"storage_object_changed_since_archive"});
    const token=await googleToken();
    const response=await fetch("https://www.googleapis.com/drive/v3/files/"+
      encodeURIComponent(record.drive_file_id)+"?alt=media",{
      headers:{Authorization:"Bearer "+token}});
    if(!response.ok)throw Error("drive_archive_unavailable");
    const cipher=new Uint8Array(await response.arrayBuffer());
    if(cipher.length<MAGIC.length+12+16||
      !MAGIC.every((v,i)=>cipher[i]===v))throw Error("archive_header_invalid");
    const iv=cipher.slice(MAGIC.length,MAGIC.length+12);
    const plain=new Uint8Array(await crypto.subtle.decrypt(
      {name:"AES-GCM",iv},await key(),cipher.slice(MAGIC.length+12)));
    if(plain.length!==raw.length||await sha256(plain)!==liveHash)
      throw Error("archive_content_mismatch");
    return out(200,{ok:true,archive_readable:true,
      matches_current_object:true,bytes_checked:raw.length,
      checksum:"sha256",encrypted:"aes-256-gcm"});
  }catch(e){
    console.error("[storage-archive-verify] verification failed",e instanceof Error?e.message:"unknown");
    return out(503,{ok:false,error:"verification_failed"});
  }
});
