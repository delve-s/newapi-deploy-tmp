const specifications = {
  'Seedance2.0-mini-N16': { target: 'sd_2.0_mini_discount', family: 'sd_mini', max: 15, resolutions: ['480p','720p'] },
  'Seedance2.0-fast-N16': { target: 'sd_2.0_fast_discount', family: 'sd_fast', max: 15, resolutions: ['480p','720p'] },
  'Seedance2.0-N16': { target: 'sd_2.0_discount', family: 'sd', max: 15, resolutions: ['480p','720p','1080p'] },
  'Seedance2.5-N16': { target: 'sd_2.5_discount_v1', family: 'sd_2.5', max: 30, resolutions: ['480p','720p','1080p'] },
};
function schema(resolutions) {
  return {
    output_tokens: {type:'number',unit:'token',description:{en:'Video generation unit price',zh:'视频生成单价'}},
    has_reference_video: {enum:['no','yes'],description:{en:'Reference video input',zh:'参考视频输入'},enumLabels:{no:{en:'No reference video',zh:'无参考视频'},yes:{en:'With reference video',zh:'有参考视频'}}},
    resolution: {enum:resolutions,description:{en:'Output resolution',zh:'输出分辨率'}},
  };
}
function examples(resolutions) {
  const result=[];
  for(const resolution of resolutions) for(const has_reference_video of ['no','yes']) result.push({label:resolution+' · '+(has_reference_video==='yes'?'有参考视频':'无参考视频')+' · 1M Token',facts:{output_tokens:1000000,has_reference_video,resolution}});
  return result;
}
export const meta = {
  apiVersion:1,key:'n16-video',name:'N16 Seedance',version:'1.2.2',author:{name:'DelveSoul'},requiredCapabilities:['task-billing-hold@1'],
  description:{en:'Seedance video generation with an approved media library',zh:'Seedance视频生成与素材库审核'},
  fetchMode:'per_task',upstreams:['vendor'],protocols:['openai_video'],models:Object.keys(specifications),
  usageSchema:schema(['480p','720p','1080p']),usageExamples:examples(['480p','720p','1080p']),
  usageProfiles:Object.keys(specifications).map(model=>({models:[model],schema:schema(specifications[model].resolutions),examples:examples(specifications[model].resolutions)})),
};
const safeMessage='视频服务暂时不可用，请稍后查看任务状态；提交结果不确定时请勿重复提交。';
function string(value) { return typeof value==='string'?value.trim():''; }
function specOf(ctx) {
  const model=ctx.upstreamModel || ctx.model;
  const spec=specifications[model] || Object.values(specifications).find(s=>s.target===model);
  if(!spec)throw new Error('不支持的模型');
  return spec;
}
function endpoint(ctx) {
  const value=string(ctx.baseUrl).replace(/\/+$/,'');
  // The private boundary is mandatory: it masks non-2xx bodies before the host
  // handles them and owns material preparation and paid-submit replay fencing.
  if(value!=='http://n16-safe-upstream:8080')throw new Error('视频渠道安全出口尚未配置，请联系管理员');
  return value+'/internal/v1/videos';
}
function mediaURL(value) {
  if(typeof value!=='string' || value.length>8192 || !/^https:\/\/[^\s/@?#]+(?:[/?][^\s#]*)?$/i.test(value))throw new Error('素材必须使用有效的HTTPS公开链接');
  const host=value.slice(8).split(/[/?]/)[0].toLowerCase();
  if(host==='localhost' || host.startsWith('[') || /^\d+(?:\.\d+){3}(?::\d+)?$/.test(host))throw new Error('素材必须使用公开域名链接');
  return value;
}
// Canvas's built-in "newapi-channel-1" (NewAPI media task) protocol wraps the prompt, media and
// settings in input/parameters. Unwrap that envelope onto this adapter's flat contract first, so
// the same model limits, keyframe rules, material checks and billing apply to catalog channels.
function unwrapLegacyEnvelope(r) {
  // Only the complete envelope is unwrapped; a stray input or parameters key stays rejected by the whitelist.
  if(r.input===undefined||r.parameters===undefined)return r;
  if(!r.input||typeof r.input!=='object'||Array.isArray(r.input)||!r.parameters||typeof r.parameters!=='object'||Array.isArray(r.parameters))throw new Error('input与parameters必须是JSON对象');
  if(['prompt','content','duration','seconds','resolution','ratio','aspect_ratio','images','videos','audios','reference_images','reference_videos','reference_audios','first_image','last_image'].some(k=>r[k]!==undefined))throw new Error('input/parameters信封不能与平铺字段混用');
  for(const key of Object.keys(r.input))if(!['prompt','media'].includes(key))throw new Error('不支持的input字段：'+key);
  for(const key of Object.keys(r.parameters))if(!['resolution','ratio','duration','watermark','prompt_extend','generate_audio'].includes(key))throw new Error('不支持的parameters字段：'+key);
  const out={...r};delete out.input;delete out.parameters;
  out.prompt=r.input.prompt;
  const roles={reference_image:['images','reference'],first_frame:['first_image','first_frame'],last_frame:['last_image','last_frame'],reference_video:['videos','reference'],reference_voice:['audios','reference'],reference_audio:['audios','reference']};
  if(r.input.media!==undefined) {
    if(!Array.isArray(r.input.media))throw new Error('input.media必须是数组');
    for(const item of r.input.media) {
      const kind=item&&typeof item==='object'&&!Array.isArray(item)&&typeof item.type==='string'?item.type.replace(/-/g,'_'):'';
      const role=Object.prototype.hasOwnProperty.call(roles,kind)?roles[kind]:undefined;
      if(!role)throw new Error('不支持的素材类型：'+String(item&&item.type));
      (out[role[0]]||(out[role[0]]=[])).push(item.url);
    }
  }
  const flag=name=>{const v=r.parameters[name];if(v!==undefined&&v!==null&&typeof v!=='boolean')throw new Error(name+'必须是布尔值');return v;};
  // Same rule as the flat contract: the channel has no watermark option, so an explicit request is refused.
  if(flag('watermark')===true)throw new Error('当前渠道不支持自定义水印');
  // The canvas always sends prompt_extend; this channel has no prompt rewriting option.
  if(flag('prompt_extend')===true)throw new Error('提示词智能扩写（prompt_extend）当前渠道暂不支持，请关闭后重试');
  if(r.parameters.generate_audio!==undefined&&r.parameters.generate_audio!==null)out.generate_audio=r.parameters.generate_audio;
  if(r.parameters.resolution!==undefined)out.resolution=r.parameters.resolution;
  if(r.parameters.ratio!==undefined)out.ratio=r.parameters.ratio;
  if(r.parameters.duration!==undefined)out.duration=r.parameters.duration;
  return out;
}
function normalize(ctx) {
  const spec=specOf(ctx);let r=ctx.requestBody;
  if(!r || typeof r!=='object' || Array.isArray(r))throw new Error('请使用JSON提交生成参数');
  r=unwrapLegacyEnvelope(r);
  const allowed=['model','prompt','content','duration','seconds','resolution','ratio','aspect_ratio','images','videos','audios','reference_images','reference_videos','reference_audios','first_image','last_image','generate_audio','return_last_frame','seed','watermark','n','output_format','omni_reference_task_type'];
  for(const key of Object.keys(r))if(!allowed.includes(key) && r[key]!==undefined)throw new Error('不支持的生成参数：'+key);
  const raw=r.duration===undefined?(r.seconds===undefined?5:r.seconds):r.duration;
  const duration=Number(raw);
  if(!['number','string'].includes(typeof raw) || !Number.isInteger(duration) || duration!==-1&&(duration<4||duration>spec.max))throw new Error('生成时长超出所选模型范围');
  if(r.seconds!==undefined&&Number(r.seconds)!==duration)throw new Error('duration与seconds不能冲突');
  const resolution=string(r.resolution || '720p').toLowerCase(),ratio=string(r.ratio || r.aspect_ratio || '16:9');
  if(!spec.resolutions.includes(resolution))throw new Error('不支持所选分辨率');
  if(r.ratio&&r.aspect_ratio&&r.ratio!==r.aspect_ratio)throw new Error('画幅参数不能冲突');
  if(!['16:9','9:16','1:1','4:3','3:4','21:9','adaptive'].includes(ratio))throw new Error('不支持所选画幅');
  if(r.n!==undefined&&r.n!==1)throw new Error('每次只支持生成一个视频');
  if(r.output_format!==undefined&&r.output_format!=='mp4')throw new Error('当前仅支持MP4输出');
  if(r.omni_reference_task_type!==undefined&&r.omni_reference_task_type!=='reference')throw new Error('编辑和延长需要单独验证后开放');
  for(const key of ['generate_audio','return_last_frame','watermark'])if(r[key]!==undefined&&typeof r[key]!=='boolean')throw new Error(key+'必须是布尔值');
  if(r.return_last_frame===true)throw new Error('尾帧下载接口验证完成后开放，当前请勿启用return_last_frame');
  if(r.watermark===true)throw new Error('当前渠道不支持自定义水印');
  if(r.seed!==undefined&&(!Number.isInteger(r.seed)||r.seed< -1||r.seed>2147483647))throw new Error('随机种子无效');
  const body={model:spec.target,prompt:string(r.prompt),duration,resolution,aspect_ratio:ratio,generate_audio:r.generate_audio===undefined?true:r.generate_audio,return_last_frame:r.return_last_frame===undefined?false:r.return_last_frame,output_format:'mp4'};
  if(r.seed!==undefined)body.seed=r.seed;
  const fields=['reference_images','reference_videos','reference_audios','first_image','last_image'];
  if(r.content!==undefined) {
    if(!Array.isArray(r.content)||['prompt','images','videos','audios',...fields].some(k=>r[k]!==undefined))throw new Error('content不能与其他提示词或素材字段混用');
    for(const part of r.content) {
      if(!part||typeof part!=='object')throw new Error('素材格式无效');
      if(part.type==='text'){body.prompt+=string(part.text);continue;}
      const map={image_url:{reference_image:'reference_images',first_frame:'first_image',last_frame:'last_image'},video_url:{reference_video:'reference_videos'},audio_url:{reference_audio:'reference_audios'}};
      const roles=map[part.type],role=part.role || ({image_url:'reference_image',video_url:'reference_video',audio_url:'reference_audio'})[part.type];
      if(!roles||!roles[role])throw new Error('素材角色无效');
      const key=roles[role];if(!body[key])body[key]=[];
      body[key].push(mediaURL((part[part.type]||{}).url));
    }
  } else {
    for(const [key,alias] of [['reference_images','images'],['reference_videos','videos'],['reference_audios','audios'],['first_image'],['last_image']]) {
      if(alias&&r[key]!==undefined&&r[alias]!==undefined)throw new Error('素材字段不能重复');
      const values=r[key]===undefined?(alias?r[alias]:undefined):r[key];
      if(values===undefined)continue;
      if(!Array.isArray(values))throw new Error('素材字段必须是数组');
      body[key]=values.map(mediaURL);
    }
  }
  const count=k=>(body[k]||[]).length;
  // The same file twice only wastes a material slot and confuses the citation numbering, so ordinary
  // references must be unique (as on N17). An identical first and last frame is a legitimate static shot.
  const seenURLs=new Set();
  for(const key of ['reference_images','reference_videos','reference_audios'])for(const url of body[key]||[]){if(seenURLs.has(url))throw new Error('素材链接不能重复');seenURLs.add(url);}
  // Use the documented conservative common limit until the 2.5 page's conflicting
  // bottom-of-page limits have been confirmed against the account capabilities.
  if(count('reference_images')>9||count('reference_videos')>3||count('reference_audios')>3||count('first_image')>1||count('last_image')>1||fields.reduce((n,k)=>n+count(k),0)>12)throw new Error('素材数量超出当前渠道范围');
  if(count('last_image')&&!count('first_image'))throw new Error('使用尾帧时必须连接首帧');
  if((count('first_image')||count('last_image'))&&(count('reference_images')||count('reference_videos')||count('reference_audios')))throw new Error('首尾帧与多模态参考不能混用');
  if(count('reference_audios')&&!count('reference_images')&&!count('reference_videos'))throw new Error('参考音频必须搭配图片或视频');
  if(!body.prompt||body.prompt.length>5000||/--(?:duration|resolution|ratio|frames|fps)\b/i.test(body.prompt))throw new Error('提示词不能为空、不能超过5000字，规格参数请使用独立字段');
  if(spec.family==='sd_2.5') {
    body.omni_reference_task_type='reference';
    if(count('first_image'))body.aspect_ratio='adaptive';
  }
  return {spec,body,hasVideo:count('reference_videos')>0};
}
function snapshot(ctx) {
  const n=normalize(ctx),res=n.body.resolution;
  // Reservation only. Actual settlement always requires the upstream's measured
  // billing tokens, including its reference-video minimum token amount.
  const pixels={'480p':992*432,'720p':1112*834,'1080p':2206*946}[res];
  const output=n.body.duration===-1?n.spec.max:n.body.duration;
  const seconds=n.hasVideo?Math.max(output+30,output*2):output;
  const output_tokens=Math.ceil(seconds*pixels*24/1024*1.25);
  if(!Number.isSafeInteger(output_tokens)||output_tokens<1||output_tokens>10000000)throw new Error('预扣用量无效');
  return {output_tokens,has_reference_video:n.hasVideo?'yes':'no',resolution:res};
}
function unwrap(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(safeMessage);
  if(value.code!==undefined&&value.code!==0&&value.code!==200)throw new Error(safeMessage);
  return value.data&&typeof value.data==='object'&&!Array.isArray(value.data)?value.data:value;
}
function tokensOf(value) {
  const b=unwrap(value);
  const authoritative=[(b.usage||{}).completion_tokens,(((b.officialResult||{}).usage)||{}).completion_tokens];
  // Completion counts are the official billable subject. Input-inclusive totals
  // are not synonymous; unusable documentation placeholders cannot override a
  // valid measured count. Conflicting authoritative measurements remain held.
  const groups=[authoritative,[b.totalTokens],[(b.usage||{}).total_tokens,b['usage.total_tokens']]];
  for(const group of groups) {
    const present=group.filter(x=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0&&x<=2147483647);
    if(present.length)return present.every(x=>x===present[0])?present[0]:0;
    if(group===authoritative&&group.some(x=>x!==undefined&&x!==null))return 0;
  }
  return 0;
}
function videoURL(value) {
  const b=unwrap(value),url=string(b.video_url||b.result_url);
  if(!/^https?:\/\//i.test(url))throw new Error('视频结果暂不可用');
  return url;
}
function officialVideoURL(value) {
  const b=unwrap(value);
  // Direct delivery is an N16-only exception. The supplier keeps the official
  // link in upstream_url and its own copy in video_url; return the first link
  // that is exactly on the Ark media bucket, never a shared object-storage
  // suffix or a supplier-controlled redirect.
  for(const url of [b.upstream_url,b.video_url,b.result_url]) {
    if(typeof url!=='string'||url.length>8192)continue;
    const match=/^https:\/\/ark-acg-cn-beijing\.tos-cn-beijing\.volces\.com(?::443)?\/[a-zA-Z0-9/_.-]+\.mp4(?:\?([^\s#]+))?$/i.exec(url);
    if(!match||/[\\\s]/.test(url)||/%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(url))continue;
    const seen=[],params={};let approved=true;
    for(const part of (match[1]?match[1].split('&'):[])) {
      const pair=/^(X-Tos-(?:Algorithm|Credential|Date|Expires|Signature|SignedHeaders))=([a-zA-Z0-9._~%+/:=-]+)$/.exec(part);
      if(!pair||seen.includes(pair[1])||/%(?![0-9a-f]{2})/i.test(pair[2])){approved=false;break;}
      seen.push(pair[1]);params[pair[1]]=pair[2];
    }
    if(!approved)continue;
    // The official link is signed for a limited time. Once it has expired the
    // content proxy is the only working delivery, so hand that out instead.
    const when=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(params['X-Tos-Date']||'');
    const ttl=/^(\d{1,7})$/.exec(params['X-Tos-Expires']||'');
    if(!when||!ttl)continue;
    const issued=Date.UTC(+when[1],+when[2]-1,+when[3],+when[4],+when[5],+when[6]);
    if(!Number.isFinite(issued)||Date.now()>=issued+(+ttl[1])*1000)continue;
    return url;
  }
  return '';
}
export function buildSubmitRequest(ctx) {
  if(ctx.action==='remix'||(ctx.files||[]).length)throw new Error('请使用公开素材URL提交');
  const id=string(ctx.publicTaskId);
  if(!/^[a-zA-Z0-9_-]{1,160}$/.test(id))throw new Error('任务提交标识无效');
  return {url:endpoint(ctx),method:'POST',headers:{Authorization:'Bearer '+ctx.apiKey,'Content-Type':'application/json','X-Video-Submit-ID':id},body:normalize(ctx).body};
}
export function extractUsage(ctx) {return ctx.usagePurpose==='billing_ratios'?null:snapshot(ctx);}
export function parseSubmitResponse(ctx,response) {
  const b=unwrap(response.body),id=string(b.id);
  if(!/^[a-zA-Z0-9_-]{1,160}$/.test(id))throw new Error(safeMessage);
  return {taskId:id,taskData:{status:'queued'},state:{usage:snapshot(ctx),_billing_hold:true}};
}
export function buildQueryRequest(ctx) {
  if(!/^[a-zA-Z0-9_-]{1,160}$/.test(ctx.taskId))throw new Error('任务编号无效');
  return {url:endpoint(ctx)+'/'+encodeURIComponent(ctx.taskId),method:'GET',headers:{Authorization:'Bearer '+ctx.apiKey}};
}
export function parseTaskResult(ctx,value) {
  const b=unwrap(value),map={queued:'QUEUED',pending:'QUEUED',processing:'IN_PROGRESS',in_progress:'IN_PROGRESS',running:'IN_PROGRESS',completed:'SUCCESS',succeeded:'SUCCESS',failed:'FAILURE',cancelled:'FAILURE',expired:'FAILURE'};
  const status=map[string(b.status).toLowerCase()]||'UNKNOWN';
  if(status==='FAILURE')return {status,reason:'视频生成失败，请检查素材或稍后重试；持续失败请联系管理员',state:{...(ctx.state||{}),_billing_hold:false}};
  if(status!=='SUCCESS')return {status,state:{...(ctx.state||{}),_billing_hold:true,reconciliation_required:b.reconciliation_required===true}};
  const tokens=tokensOf(value);
  if(!tokens)return {status:'IN_PROGRESS',state:{...(ctx.state||{}),_billing_hold:true,billing_usage_pending:true,reconciliation_required:true}};
  return {status,url:videoURL(value),completion_tokens:tokens,total_tokens:tokens,state:{...(ctx.state||{}),_billing_hold:false,billing_usage_pending:false,reconciliation_required:false}};
}
export function extractUsageOnComplete(ctx,result,value) {
  if(!result||result.status!=='SUCCESS')return {};
  const tokens=tokensOf(value);
  if(!tokens)throw new Error('生成任务缺少有效结算用量，请联系管理员核对');
  return {output_tokens:tokens};
}
export function listArtifacts(task) {return task.status==='SUCCESS'?[{key:'video',type:'video',mimeType:'video/mp4'}]:[];}
export function buildContentRequest(ctx) {
  if(ctx.artifactKey!=='video')throw new Error('artifact_not_found');
  return {url:videoURL(ctx.data),method:(ctx.clientRequest||{}).method||'GET',credentialless:true};
}
export const protocols={openai_video:{
  decodeRequest(ctx) {
    if(!ctx.body||ctx.body.kind!=='json')throw new Error('请使用JSON提交生成参数');
    const model=ctx.model||ctx.body.value.model;
    normalize({model,upstreamModel:ctx.upstreamModel,requestBody:ctx.body.value});
    return {kind:'submit',model,action:'text_to_video',requestBody:ctx.body.value};
  },
  render(ctx,task) {
    const status={NOT_START:'queued',SUBMITTED:'queued',QUEUED:'queued',IN_PROGRESS:'in_progress',SUCCESS:'completed',FAILURE:'failed'};
    const out={id:task.task_id,object:'video',model:(task.properties||{}).origin_model_name||ctx.model,status:status[task.status]||'unknown'};
    if(task.status==='SUCCESS') {
      const tokens=tokensOf(task.data);
      if(!tokens){out.status='in_progress';return out;}
      out.usage={completion_tokens:tokens,total_tokens:tokens};
      out.url=officialVideoURL(task.data)||'/v1/videos/'+encodeURIComponent(task.task_id)+'/content';
    }
    if(task.status==='FAILURE')out.error={code:'video_generation_failed',message:'视频生成失败，请检查提示词或素材；持续失败请联系管理员并提供任务编号'};
    return out;
  },
}};
