import { createClient } from "npm:@supabase/supabase-js@2.75.0";

// Private encrypted CURRENT Storage archive index. Read-only with respect to
// existing Storage, lesson/user records, and previously uploaded Drive files.
// Check existence/size of every historical asset archive referenced by today's
// active 2 buckets. This does not verify every archive's cryptographic content.
const BUCKETS=["board-assets","textbooks"];
const ENC=new TextEncoder(),DEC=new TextDecoder();
const MAGIC=ENC.encode("MATHSTMI1");
const ASSET_OVERHEAD=ENC.encode("MATHASST1").length+12+16;
const BASE="https://www.googleapis.com";
function reply(code:number,value:Record<string,unknown>){
  return Response.json(value,{status:code,headers:{"Cache-Control":"no-store"}});
}
function admin(){
  const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!key)throw Error("supabase_env_missing");
  return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
}
function concat(...xs:Uint8Array[]){
  const buffer=new Uint8Array(xs.reduce((n,x)=>n+x.length,0));
  let i=0;for(const x of xs){buffer.set(x,i);i+=x.length;}
  return buffer;
}
async function sha(text:string){
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",ENC.encode(text)));
  return [...digest].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function key(){
  const raw=Deno.env.get("BACKUP_ENCRYPTION_KEY_B64")||"";
  const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
  if(bytes.length!==32)throw Error("encryption_key_invalid");
  return crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
}
async function makeBlob(source:string,secret:CryptoKey){
  const gzip=new Uint8Array(await new Response(
    new Blob([ENC.encode(source)]).stream().pipeThrough(new CompressionStream("gzip"))
  ).arrayBuffer());
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},secret,gzip));
  return concat(MAGIC,iv,ct);
}
async function unpack(raw:Uint8Array,secret:CryptoKey){
  if(raw.length<=MAGIC.length+12+16||!MAGIC.every((n,i)=>n===raw[i]))
    throw Error("manifest_archive_invalid");
  const iv=raw.slice(MAGIC.length,MAGIC.length+12);
  const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv},secret,
    raw.slice(MAGIC.length+12));
  return DEC.decode(await new Response(new Blob([bytes])
    .stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
async function token(){
  const fields={
    client_id:Deno.env.get("GOOGLE_CLIENT_ID")||"",
    client_secret:Deno.env.get("GOOGLE_CLIENT_SECRET")||"",
    refresh_token:Deno.env.get("GOOGLE_REFRESH_TOKEN")||"",
    grant_type:"refresh_token"
  };
  if(!fields.client_id||!fields.client_secret||!fields.refresh_token)
    throw Error("google_credentials_missing");
  const res=await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams(fields)
  });
  if(!res.ok)throw Error("google_token_failed:"+res.status);
  const data=await res.json();
  if(!data.access_token)throw Error("google_token_missing");
  return data.access_token as string;
}
async function folder(root:string,bearer:string){
  const response=await fetch(BASE+"/drive/v3/files?fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+bearer,
      "Content-Type":"application/json"},
    body:JSON.stringify({name:"mathroom-storage-archive-index-"+
      new Date().toISOString().replace(/[:.]/g,"-"),
      parents:[root],mimeType:"application/vnd.google-apps.folder"})
  });
  if(!response.ok)throw Error("drive_folder_failed:"+response.status);
  const data=await response.json();
  if(!data.id)throw Error("drive_folder_id_missing");
  return data.id as string;
}
async function upload(parent:string,filename:string,data:Uint8Array,bearer:string){
  const boundary="stmi"+crypto.randomUUID().replace(/-/g,"");
  const hdr=ENC.encode("--"+boundary+
    "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+
    JSON.stringify({name:filename,parents:[parent],mimeType:"application/octet-stream"})+
    "\r\n--"+boundary+"\r\nContent-Type: application/octet-stream\r\n\r\n");
  const content=concat(hdr,data,ENC.encode("\r\n--"+boundary+"--"));
  const res=await fetch(BASE+"/upload/drive/v3/files?uploadType=multipart&fields=id",{
    method:"POST",headers:{Authorization:"Bearer "+bearer,
      "Content-Type":"multipart/related; boundary="+boundary},body:content
  });
  if(!res.ok)throw Error("manifest_upload_failed:"+res.status);
  const reply=await res.json();
  if(!reply.id)throw Error("uploaded_manifest_missing");
  return reply.id as string;
}
async function download(id:string,bearer:string){
  const res=await fetch(BASE+"/drive/v3/files/"+encodeURIComponent(id)+"?alt=media",
    {headers:{Authorization:"Bearer "+bearer}});
  if(!res.ok)throw Error("manifest_read_failed:"+res.status);
  return new Uint8Array(await res.arrayBuffer());
}
async function liveBucketFiles(client:ReturnType<typeof admin>,bucket:string){
  const collected:{path:string;updated:string;size:number;mime:string}[]=[];
  const queue=[""];
  while(queue.length){
    const prefix=queue.shift()!;
    for(let offset=0;;offset+=1000){
      const {data,error}=await client.storage.from(bucket).list(prefix,{
        limit:1000,offset,sortBy:{column:"name",order:"asc"}
      });
      if(error)throw Error("storage_list_failed:"+bucket);
      for(const item of data||[]){
        const path=prefix?prefix+"/"+item.name:item.name;
        if(!item.id&&!item.metadata){queue.push(path);continue;}
        collected.push({path,updated:String(item.updated_at||item.created_at||""),
          size:Number(item.metadata?.size||0),
          mime:String(item.metadata?.mimetype||item.metadata?.contentType||"")});
      }
      if((data||[]).length<1000)break;
    }
  }
  return collected;
}
async function verifyDriveObjects(items:{drive_id:string;size:number}[],bearer:string){
  for(let i=0;i<items.length;i+=5){
    await Promise.all(items.slice(i,i+5).map(async item=>{
      const response=await fetch(BASE+"/drive/v3/files/"+
        encodeURIComponent(item.drive_id)+"?fields=id,size,trashed",{
        headers:{Authorization:"Bearer "+bearer}
      });
      if(!response.ok)throw Error("archived_drive_file_missing");
      const data=await response.json();
      if(data.trashed===true||Number(data.size)!==item.size+ASSET_OVERHEAD)
        throw Error("archived_drive_file_size_invalid");
    }));
  }
}
async function execute(){
  const client=admin();
  const runId=crypto.randomUUID();
  const started=new Date().toISOString();
  const root=Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
  if(!root)throw Error("drive_root_missing");
  const [bearer,crypt]=await Promise.all([token(),key()]);
  const folderId=await folder(root,bearer);
  const {error:insertErr}=await client.from("backup_runs").insert({
    run_id:runId,started_at:started,status:"running",
    phase:"storage_manifest_v1_verifying",drive_folder_id:folderId
  });
  if(insertErr)throw Error("manifest_run_insert_failed");
  try{
    const archiveRows=[];
    for(let offset=0;;offset+=800){
      const {data,error}=await client.from("backup_storage_items")
        .select("bucket_id,object_name,object_size,object_updated_at,raw_sha256,drive_file_id,object_mime_type")
        .in("bucket_id",BUCKETS).order("bucket_id").order("object_name")
        .range(offset,offset+799);
      if(error)throw Error("archive_index_read_failed");
      archiveRows.push(...(data||[]));
      if((data||[]).length<800)break;
    }
    const index=new Map(archiveRows.map(x=>[x.bucket_id+":"+x.object_name,x]));
    const all=[];
    for(const bucket of BUCKETS){
      const files=await liveBucketFiles(client,bucket);
      for(const file of files){
        const reference=index.get(bucket+":"+file.path);
        if(!reference||!reference.drive_file_id||!reference.raw_sha256)
          throw Error("current_storage_file_missing_archive");
        if(Number(reference.object_size)!==file.size||
          new Date(reference.object_updated_at).getTime()!==new Date(file.updated).getTime())
          throw Error("current_file_differs_from_archive_index");
        all.push({
          bucket,path:file.path,size:file.size,
          updated_at:file.updated,mime:file.mime,
          sha256:reference.raw_sha256,drive_archive_id:reference.drive_file_id
        });
      }
    }
    if(!all.length)throw Error("empty_storage_inventory");
    await verifyDriveObjects(all.map(x=>({drive_id:x.drive_archive_id,
      size:x.size})),bearer);
    const manifesto=JSON.stringify({
      scope:"mathroom-current-storage-archive-index",version:1,
      run_id:runId,project_ref:"zuemhjhcgxzjivxvucbp",
      created_at:new Date().toISOString(),objects:all,
      check:"All current objects matched archived index metadata, and the archive Drive file exists with expected encrypted size.",
      limitations:["Full AES-GCM decrypt and content hash not checked for every object",
        "No database SQL DDL, Auth, or independent end-to-end restore",
        "Current Storage at time of scan, not transactionally consistent with database export"]
    });
    const sha256=await sha(manifesto);
    const file=await upload(folderId,"current-storage-index.json.gz.aes",
      await makeBlob(manifesto,crypt),bearer);
    const restored=await unpack(await download(file,bearer),crypt);
    if(await sha(restored)!==sha256||JSON.parse(restored).objects.length!==all.length)
      throw Error("manifest_integrity_check_failed");
    const {error:updateError}=await client.from("backup_runs").update({
      status:"success",phase:"storage_manifest_v1_verified",
      manifest_file_id:file,finished_at:new Date().toISOString(),
      assets_total:all.length,assets_archived:0,
      database_sha256:sha256,last_progress_at:new Date().toISOString()
    }).eq("run_id",runId);
    if(updateError)throw Error("manifest_run_complete_failed");
    return reply(200,{ok:true,scope:"storage_archive_index_only",
      current_objects:all.length,drive_file_metadata_verified:all.length,
      encrypted_manifest_verified:true,bytes_indexed:all.reduce((a,x)=>a+x.size,0),
      full_restore_verified:false});
  }catch(e){
    const reason=e instanceof Error?e.message:"unexpected";
    console.error("[storage-index-manifest]",reason);
    await client.from("backup_runs").update({
      status:"failed",phase:"storage_manifest_v1_failed",
      error:reason,finished_at:new Date().toISOString()
    }).eq("run_id",runId);
    return reply(503,{ok:false,error:"storage_index_failed"});
  }
}
Deno.serve(async req=>{
  if(req.method!=="POST")return reply(405,{error:"method_not_allowed"});
  const secret=Deno.env.get("BACKUP_CRON_SECRET")||"";
  if(!secret||req.headers.get("x-backup-secret")!==secret)
    return reply(403,{error:"forbidden"});
  return execute();
});
