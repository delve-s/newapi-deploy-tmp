export const meta = {
 apiVersion:1, key:"n01-seedance-fast", name:"N01 Seedance Fast",
 icon:"text:N01", description:{en:"OpenAI-compatible sd-2.0-fast video adapter",zh:"sd-2.0-fast 视频接口"},
 version:"1.0.2", author:{name:"DelveSoul"}, models:["sd-2.0-fast"],
 fetchMode:"per_task", upstreams:["vendor","new_api"], baseUrl:"http://103.242.14.110:3000",
 usageSchema:{
  videos:{type:"number",unit:"count",unitLabel:{en:"video",zh:"次"},description:{en:"Video generation count",zh:"视频生成次数"}},
  seconds:{type:"number",unit:"second",description:{en:"Requested video duration",zh:"请求视频时长"}}
 }, protocols:["openai_video"]
};
function txt(v){return String(v===undefined||v===null?"":v).trim();}
function normalize(req,model){
 if(model!=="sd-2.0-fast")throw new Error("unsupported upstream model");
 if(!req||typeof req!=="object"||Array.isArray(req))throw new Error("request must be an object");
 if(!txt(req.prompt))throw new Error("prompt is required");
 if(req.n!==undefined&&Number(req.n)!==1)throw new Error("only one video per request is supported");
 const out=Object.assign({},req,{model:model});
 return out;
}
export function buildSubmitRequest(ctx){
 if(ctx.action==="remix")throw new Error("remix is not supported");
 const body=normalize(ctx.requestBody,txt(ctx.upstreamModel||ctx.model));
 const headers={Authorization:"Bearer "+ctx.apiKey};
 const url=ctx.baseUrl.replace(/\/+$/,"")+"/v1/videos";
 if((ctx.files||[]).length){
  const parts=[];
  for(const name of Object.keys(body)){
   const value=body[name];
   if(value!==undefined&&value!==null)parts.push({name:name,value:typeof value==="object"?JSON.stringify(value):value});
  }
  for(const file of ctx.files)parts.push({name:file.field,fileRef:file.ref,filename:file.filename});
  return {url:url,method:"POST",headers:headers,bodyType:"multipart",parts:parts};
 }
 headers["Content-Type"]="application/json";
 return {url:url,method:"POST",headers:headers,body:body};
}
export function parseSubmitResponse(ctx,resp){
 const b=resp.body||{},id=b.id||b.task_id;
 if(!id)throw new Error("task_id is empty");
 return {taskId:id,taskData:b};
}
export function extractUsage(ctx){
 if(ctx.usagePurpose==="billing_ratios")return null;
 const b=normalize(ctx.requestBody,txt(ctx.upstreamModel||ctx.model)),out={videos:1};
 const n=Number(b.seconds===undefined?b.duration:b.seconds);
 if(Number.isFinite(n)&&n>0)out.seconds=n;
 return out;
}
export function extractUsageOnComplete(task,result,body){
 if(!result||result.status!=="SUCCESS")return {};
 const out={videos:1},b=body||{},n=Number(b.seconds===undefined?b.duration:b.seconds);
 if(Number.isFinite(n)&&n>0)out.seconds=n;
 return out;
}
export function buildQueryRequest(ctx){
 return {url:ctx.baseUrl.replace(/\/+$/,"")+"/v1/videos/"+encodeURIComponent(ctx.taskId),method:"GET",headers:{Authorization:"Bearer "+ctx.apiKey}};
}
export function parseTaskResult(ctx,body){
 const b=body||{},m={queued:"QUEUED",pending:"QUEUED",running:"IN_PROGRESS",processing:"IN_PROGRESS",in_progress:"IN_PROGRESS",succeeded:"SUCCESS",completed:"SUCCESS",failed:"FAILURE",canceled:"FAILURE",cancelled:"FAILURE"};
 const s=m[txt(b.status).toLowerCase()],out={status:s||"UNKNOWN"};
 if(!s)out.reason="unrecognized status: "+txt(b.status);
 if(out.status==="FAILURE")out.reason=txt((b.error||{}).message||b.error||b.fail_reason)||"task failed";
 return out;
}
export function listArtifacts(task){return task.status==="SUCCESS"?[{key:"video",type:"video"}]:[];}
export function buildContentRequest(ctx){
 if(ctx.artifactKey!=="video")throw new Error("artifact_not_found");
 const d=ctx.data||{},u=txt((d.metadata||{}).direct_url||(d.metadata||{}).url||d.video_url||(d.content||{}).video_url||d.url||((d.results||[])[0]||{}).url);
 if(/^https:\/\//i.test(u))return {url:u,method:ctx.clientRequest.method,credentialless:true};
 return {url:ctx.baseUrl.replace(/\/+$/,"")+"/v1/videos/"+encodeURIComponent(ctx.upstreamTaskId)+"/content",method:ctx.clientRequest.method,headers:{Authorization:"Bearer "+ctx.apiKey}};
}
export const protocols={openai_video:{
 decodeRequest:function(ctx){
  const b=ctx.body||{};let req;
  if(b.kind==="json"){req=b.value;}
  else if(b.kind==="multipart"){
   req={};
   for(const k of Object.keys(b.fields||{})){
    const a=b.fields[k]||[];
    if(a.length!==1)throw new Error("field must be provided once: "+k);
    req[k]=a[0];
   }
   if(req.metadata!==undefined)req.metadata=JSON.parse(req.metadata);
  }else throw new Error("JSON or multipart body required");
  const model=txt(ctx.model||(req||{}).model);
  const requestBody=normalize(req,txt(ctx.upstreamModel)||model);
  return {kind:"submit",model:model,action:(ctx.body.files||[]).length||req.input_reference||req.image||req.images?"image_to_video":"text_to_video",requestBody:requestBody};
 },
 render:function(ctx,task){
    const statuses = { NOT_START: "queued", SUBMITTED: "queued", QUEUED: "queued", IN_PROGRESS: "in_progress", SUCCESS: "completed", FAILURE: "failed" };
    const out = { id: task.task_id, object: "video", status: statuses[task.status] || "unknown" };
    // Raw task data remains internal for polling, metering and artifact retrieval.
    const d = task.data && typeof task.data === "object" && !Array.isArray(task.data) ? task.data : {};
    for (const key of ["seconds", "duration"]) {
      const value = d[key];
      const scalar = typeof value === "number" || typeof value === "string" && value.trim() !== "";
      if (scalar && Number.isFinite(Number(value)) && Number(value) >= 0) out[key] = value;
    }
    for (const key of ["resolution", "size", "ratio"]) {
      const value = d[key];
      if (typeof value === "string" && /^[0-9]{1,5}(?:[pP]|[xX:][0-9]{1,5})$/.test(value)) out[key] = value;
    }
    if (task.status === "SUCCESS") {
      // Clients retrieve video through the authenticated content/artifact APIs.
      // A public-origin URL would lose auth for callers on an internal origin.
      const usage = {};
      const source = d.usage && typeof d.usage === "object" ? d.usage : {};
      for (const key of ["input_tokens", "output_tokens", "prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens"]) {
        if (typeof source[key] === "number" && Number.isFinite(source[key]) && source[key] >= 0) usage[key] = source[key];
      }
      if (Object.keys(usage).length) out.usage = usage;
    }
    if (task.status === "FAILURE") out.error = { code: "video_generation_failed", message: "视频生成失败，请调整提示词或素材后重试；持续失败请联系管理员并提供任务编号。" };
    return out;
  }
}};
