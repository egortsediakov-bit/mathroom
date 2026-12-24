import { LiveKitAPI } from "npm:livekit-server-sdk@2.20.2";

// Read-only LiveKit credentials/connectivity check. No rooms, tokens,
// participants or user data are created or modified.
// This one-time operational endpoint requires an existing server-side secret;
// never expose its value in logs, source control or HTTP responses.
Deno.serve(async (req: Request) => {
  const reply=(status:number,result:Record<string,unknown>)=>
    new Response(JSON.stringify(result),{status,headers:{
      "Content-Type":"application/json","Cache-Control":"no-store"
    }});
  if(req.method!=="POST")return reply(405,{ok:false,error:"method_not_allowed"});
  const credential=Deno.env.get("BACKUP_CRON_SECRET");
  if(!credential||req.headers.get("x-backup-secret")!==credential)
    return reply(403,{ok:false,error:"forbidden"});
  const serverUrl=Deno.env.get("LIVEKIT_URL")||"";
  const apiKey=Deno.env.get("LIVEKIT_API_KEY")||"";
  const apiSecret=Deno.env.get("LIVEKIT_API_SECRET")||"";
  const configured=!!serverUrl&&!!apiKey&&!!apiSecret;
  if(!configured)
    return reply(503,{ok:false,configured:false,server_api_ok:false,
      error:"livekit_env_incomplete"});
  if(!/^wss:\/\/[^/]+\/?$/.test(serverUrl))
    return reply(503,{ok:false,configured:true,server_api_ok:false,
      error:"invalid_server_url"});
  try {
    const api=new LiveKitAPI({
      host:serverUrl.replace(/^wss:/,"https:"),apiKey,secret:apiSecret
    });
    const rooms=await api.room.listRooms([]);
    if(!Array.isArray(rooms))throw Error("unexpected_livekit_api_response");
    return reply(200,{ok:true,configured:true,server_api_ok:true,
      read_only:true});
  }catch(e) {
    // Don't include raw exception details: they may contain backend URLs
    // or auth metadata. This endpoint is only for connectivity validation.
    console.error("[livekit-preflight] credential or server API check failed");
    return reply(503,{ok:false,configured:true,server_api_ok:false,
      error:"server_api_check_failed"});
  }
});
