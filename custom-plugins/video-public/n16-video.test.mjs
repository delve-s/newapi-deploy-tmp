import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as plugin from './n16-video.mjs';

const context = (body = {}, model = 'Seedance2.0-mini-N16') => ({
  model, publicTaskId: 'task_fixture', baseUrl: 'http://n16-safe-upstream:8080', apiKey: 'fixture-key',
  requestBody: { prompt: 'A quiet scene', ...body },
});

test('normalizes three reference types and preserves public model identity', () => {
  const ctx = context({ images: ['https://media.invalid/image.png'], videos: ['https://media.invalid/video.mp4'], audios: ['https://media.invalid/audio.mp3'], generate_audio: false });
  const out = plugin.buildSubmitRequest(ctx);
  assert.equal(out.body.model, 'sd_2.0_mini_discount');
  assert.deepEqual(out.body.reference_videos, ['https://media.invalid/video.mp4']);
  assert.deepEqual(out.body.reference_audios, ['https://media.invalid/audio.mp3']);
  assert.equal(out.body.generate_audio, false);
  assert.equal(out.headers['X-Video-Submit-ID'], 'task_fixture');
  assert.equal(out.url, 'http://n16-safe-upstream:8080/internal/v1/videos');
  assert.equal(plugin.extractUsage(ctx).has_reference_video, 'yes');
  assert.equal(plugin.extractUsage(ctx).resolution, '720p');
  assert.ok(plugin.extractUsage(ctx).output_tokens > 0);
});

test('content and keyframe roles reach the equivalent V2 fields', () => {
  const ctx = context({ prompt: undefined, content: [{ type:'text', text:'Scene' }, {type:'image_url',role:'first_frame',image_url:{url:'https://media.invalid/first.png'}}] });
  const out = plugin.buildSubmitRequest(ctx);
  assert.deepEqual(out.body.first_image, ['https://media.invalid/first.png']);
  assert.equal(plugin.extractUsage(ctx).has_reference_video, 'no');
  assert.equal(out.body.prompt, 'Scene');
});

test('rejects unpriced modes, ambiguous payloads and quantity bypasses before submission', () => {
  for (const body of [
    {duration:0}, {duration:16}, {duration:true}, {seconds:5,duration:6}, {resolution:'4k'},
    {draft:true}, {frames:999999999}, {parameters:{duration:999999}}, {metadata:{resolution:'4k'}},
    {return_last_frame:true},
    {omni_reference_task_type:'edit'}, {omni_reference_task_type:'extend'},
    {images:['assetId://private-supplier-asset']}, {images:['http://127.0.0.1/image']},
    {images:['https://user:pass@media.invalid/image']}, {audios:['https://media.invalid/audio']},
    {content:[],images:['https://media.invalid/image']}, {first_image:['https://media.invalid/first'],images:['https://media.invalid/ref']},
  ]) assert.throws(() => plugin.buildSubmitRequest(context(body)), undefined, JSON.stringify(body));
  assert.throws(() => plugin.buildSubmitRequest({...context(), baseUrl:'https://real-supplier.invalid'}));
});

test('auto duration reserves the model ceiling and 2.5 uses its own supported dimensions', () => {
  assert.deepEqual(plugin.extractUsage(context({duration:-1})),plugin.extractUsage(context({duration:15})));
  assert.ok(plugin.extractUsage(context({duration:-1,resolution:'1080p'},'Seedance2.5-N16')).output_tokens > plugin.extractUsage(context()).output_tokens);
});

test('settles only measured final billing tokens and keeps missing usage pending', () => {
  const ctx = {...context(), state:{request:{duration:5}}};
  for (const usage of [{usage:{total_tokens:194400}},{'usage.total_tokens':194400},{totalTokens:194400},{officialResult:{usage:{completion_tokens:194400}}}]) {
    const body={status:'completed',video_url:'https://supplier.invalid/video',...usage};
    const result=plugin.parseTaskResult(ctx,body);
    assert.equal(result.status,'SUCCESS');
    assert.deepEqual(plugin.extractUsageOnComplete(ctx,result,body),{output_tokens:194400});
  }
  for (const usage of [{},{'usage.total_tokens':[]},{totalTokens:-1},{totalTokens:0},{totalTokens:'194400'},{totalTokens:Infinity},{totalTokens:1.5},{totalTokens:2147483648}]) {
    const body={status:'completed',video_url:'https://supplier.invalid/video',amount:0.2,...usage};
    assert.equal(plugin.parseTaskResult(ctx,body).status,'IN_PROGRESS');
    assert.throws(()=>plugin.extractUsageOnComplete(ctx,{status:'SUCCESS'},body));
  }
  assert.equal(plugin.parseTaskResult(ctx,{status:'surprise'}).status,'UNKNOWN');
});

test('uses authoritative completion tokens without confusing input-inclusive totals or placeholders', () => {
  for(const usage of [
    {usage:{prompt_tokens:100,completion_tokens:194400,total_tokens:194500}},
    {totalTokens:194400,'usage.total_tokens':[]},
    {officialResult:{usage:{completion_tokens:194400,total_tokens:194500}}},
    {usage:{completion_tokens:194400},totalTokens:999999},
  ]) {
    const body={status:'completed',video_url:'https://media.invalid/video',...usage};
    const result=plugin.parseTaskResult(context(),body);
    assert.equal(result.status,'SUCCESS');
    assert.deepEqual(plugin.extractUsageOnComplete(context(),result,body),{output_tokens:194400});
  }
  const conflicting={status:'completed',video_url:'https://media.invalid/video',usage:{completion_tokens:194400},officialResult:{usage:{completion_tokens:200000}}};
  assert.equal(plugin.parseTaskResult(context(),conflicting).status,'IN_PROGRESS');
});

test('public query and errors never expose supplier URLs, task IDs, amount or diagnostics', () => {
  const task={task_id:'task_public',status:'SUCCESS',properties:{origin_model_name:'Seedance2.0-mini-N16'},data:{id:'supplier-private',status:'completed',totalTokens:194400,video_url:'https://supplier.invalid/result',amount:0.76,error:'upstream balance 123'}};
  const reply=plugin.protocols.openai_video.render(context(),task);
  assert.equal(reply.id,'task_public');
  assert.equal(reply.model,'Seedance2.0-mini-N16');
  assert.equal(reply.usage.total_tokens,194400);
  assert.equal(reply.url,'/v1/videos/task_public/content');
  for (const value of ['supplier.invalid','supplier-private','0.76','upstream balance']) assert.ok(!JSON.stringify(reply).includes(value));
  assert.ok(!JSON.stringify(plugin.protocols.openai_video.render(context(),{...task,status:'FAILURE'})).includes('upstream balance'));
  assert.equal(plugin.buildContentRequest({artifactKey:'video',data:task.data,clientRequest:{method:'HEAD'}}).credentialless,true);
});

test('successful N16 queries return the approved official video URL intact', () => {
  const url='https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/output/video.mp4?X-Tos-Algorithm=TOS4-HMAC-SHA256&X-Tos-Credential=fixture%2Fscope&X-Tos-Date=29991127T000000Z&X-Tos-Expires=86400&X-Tos-SignedHeaders=host&X-Tos-Signature=fixture';
  for(const model of plugin.meta.models) {
    const task={task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,video_url:url,id:'supplier-private',amount:0.76,error:'private diagnostic'}};
    const reply=plugin.protocols.openai_video.render(context({},model),task);
    assert.equal(reply.url,url);
    assert.equal(reply.model,model);
    assert.equal(reply.id,'task_public');
    assert.deepEqual(reply.usage,{completion_tokens:194400,total_tokens:194400});
    for(const marker of ['supplier-private','amount','private diagnostic'])assert.ok(!JSON.stringify(reply).includes(marker));
  }
});

test('unapproved or malformed result URLs retain the existing content proxy', () => {
  const host='ark-acg-cn-beijing.tos-cn-beijing.volces.com';
  for(const url of [
    'https://supplier.invalid/video.mp4',
    'https://'+host+'.supplier.invalid/video.mp4',
    'https://supplier.invalid/'+host+'/video.mp4',
    'https://user:password@'+host+'/video.mp4',
    'https://'+host+'@supplier.invalid/video.mp4',
    'https://'+host+':8443/video.mp4',
    'http://'+host+'/video.mp4',
    'https://'+host+'/video.mp4#private',
    'https://'+host+'/video.mp4?source=private-supplier',
    'https://'+host+'/video.mp4?X-Tos-Signature=ok&redirect=https%3A%2F%2Fsupplier.invalid',
    'https://'+host+'\\@supplier.invalid/video.mp4',
    'https://'+host+'/video.mp4\r\nLocation: https://supplier.invalid',
    'https://'+host+'/video%3Fsupplier.mp4',
    'https://'+host+'/video.mp4?X-Tos-Signature=bad%0D%0Aheader',
    null,
  ]) {
    const reply=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,video_url:url}});
    assert.equal(reply.url,'/v1/videos/task_public/content',String(url));
  }
});

test('official result delivery does not change pending, failed or missing-usage replies', () => {
  const data={video_url:'https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/output/video.mp4',error:'private supplier balance'};
  for(const status of ['QUEUED','IN_PROGRESS','FAILURE','SUCCESS']) {
    const reply=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status,data});
    assert.equal(reply.url,undefined);
    assert.ok(!JSON.stringify(reply).includes('private supplier'));
    if(status==='FAILURE')assert.equal(reply.error.code,'video_generation_failed');
    if(status==='SUCCESS')assert.equal(reply.status,'in_progress');
  }
});

test('staged and uncertain jobs hold billing privately and definitive outcomes release it', () => {
  const ctx=context();
  assert.deepEqual(plugin.meta.requiredCapabilities,['task-billing-hold@1']);
  assert.equal(plugin.parseSubmitResponse(ctx,{body:{id:'task_fixture'}}).state._billing_hold,true);
  assert.equal(plugin.parseTaskResult(ctx,{status:'processing',reconciliation_required:true}).state._billing_hold,true);
  assert.equal(plugin.parseTaskResult(ctx,{status:'completed',video_url:'https://media.invalid/video'}).state._billing_hold,true);
  assert.equal(plugin.parseTaskResult(ctx,{status:'failed'}).state._billing_hold,false);
  const value={status:'completed',totalTokens:194400,video_url:'https://media.invalid/video'};
  assert.equal(plugin.parseTaskResult(ctx,value).state._billing_hold,false);
  const reply=plugin.protocols.openai_video.render(ctx,{task_id:'task_fixture',status:'IN_PROGRESS',data:value,properties:{origin_model_name:ctx.model}});
  assert.ok(!JSON.stringify(reply).includes('hold'));
});

test('token profiles and sale catalogue use the intended public discount and stable group', () => {
  const catalog=JSON.parse(fs.readFileSync(new URL('./n16-catalog.json',import.meta.url),'utf8'));
  assert.equal(catalog.models.length,4);
  const mini=catalog.models.find(x=>x.model==='Seedance2.0-mini-N16');
  assert.equal(mini.discount,0.32);
  assert.equal(mini.prices_cny_per_million['720p'].no_reference_video,7.36);
  assert.equal(mini.prices_cny_per_million['720p'].with_reference_video,4.48);
  assert.ok(mini.expression.includes('u(\"output_tokens\") * 7.36 / 1000000'));
  assert.ok(!mini.expression.includes('1.0712328767123289'));
  for(const m of catalog.models) {
    assert.deepEqual(m.groups,['video_stable']);
    assert.ok(m.tags.includes({'0.32':'3.2折','0.42':'4.2折','0.68':'6.8折'}[m.discount]));
    assert.ok(m.expression.includes('/ 1000000'));
    assert.ok(!/second|duration|cost|procurement/.test(m.expression));
  }
  const sd25=catalog.models.find(x=>x.model==='Seedance2.5-N16');
  assert.equal(sd25.discount,0.68);
  assert.deepEqual(sd25.prices_cny_per_million,{
    '480p':{no_reference_video:47.6,with_reference_video:28.56},
    '720p':{no_reference_video:47.6,with_reference_video:28.56},
    '1080p':{no_reference_video:52.36,with_reference_video:31.28},
  });
  assert.equal(sd25.description,'一秒低至 ¥0.4570 | 官方满血满参');
  const metadata=JSON.stringify(plugin.meta);
  for(const marker of ['globalaiopc','aizfw','zcbservice','sd_2.0_mini_discount']) assert.ok(!metadata.includes(marker));
});

const OFFICIAL='https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/output/video.mp4?X-Tos-Algorithm=TOS4-HMAC-SHA256&X-Tos-Credential=fixture%2Fscope&X-Tos-Date=29991203T000000Z&X-Tos-Expires=86400&X-Tos-SignedHeaders=host&X-Tos-Signature=fixture';
const OSS='https://supplier-bucket.oss-cn-beijing.aliyuncs.com/output/video.mp4?Expires=1&Signature=fixture&OSSAccessKeyId=fixture';
test('the official link kept in upstream_url is returned to the user ahead of the supplier copy', () => {
  const reply=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,upstream_url:OFFICIAL,video_url:OSS,result_url:OSS,id:'supplier-private'}});
  assert.equal(reply.url,OFFICIAL);
  assert.ok(!JSON.stringify(reply).includes('supplier-bucket'));
  assert.ok(!JSON.stringify(reply).includes('supplier-private'));
  assert.equal(plugin.meta.version,'1.2.2');
});
test('an unapproved upstream_url falls back to an approved video_url, then to the content proxy', () => {
  const host='ark-acg-cn-beijing.tos-cn-beijing.volces.com';
  for(const bad of ['https://supplier.invalid/video.mp4','https://'+host+'.supplier.invalid/video.mp4','https://'+host+'/video.mp4?source=private-supplier','https://'+host+':8443/video.mp4','http://'+host+'/video.mp4','https://'+host+'/video.mp4?X-Tos-Signature=bad%0D%0Aheader']) {
    const approved=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,upstream_url:bad,video_url:OFFICIAL}});
    assert.equal(approved.url,OFFICIAL,'fallback to approved video_url for '+bad);
    const proxied=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,upstream_url:bad,video_url:OSS}});
    assert.equal(proxied.url,'/v1/videos/task_public/content','proxy for '+bad);
  }
  const onlyCopy=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,video_url:OSS}});
  assert.equal(onlyCopy.url,'/v1/videos/task_public/content');
  assert.ok(!JSON.stringify(onlyCopy).includes('supplier-bucket'));
});

test('an expired or undated official link falls back to the supplier copy or the content proxy', () => {
  const expired=OFFICIAL.replace('29991203T000000Z','20201203T000000Z');
  const undated=OFFICIAL.replace(/&X-Tos-Date=[^&]+/,'').replace(/&X-Tos-Expires=[^&]+/,'');
  for(const link of [expired,undated]) {
    const withCopy=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,upstream_url:link,video_url:OSS}});
    assert.equal(withCopy.url,'/v1/videos/task_public/content');
    assert.ok(!JSON.stringify(withCopy).includes('supplier-bucket'));
    const alone=plugin.protocols.openai_video.render(context(),{task_id:'task_public',status:'SUCCESS',data:{totalTokens:194400,upstream_url:link}});
    assert.equal(alone.url,'/v1/videos/task_public/content');
  }
});

test('refuses duplicate ordinary reference URLs but allows an identical first and last frame', () => {
  const dup = { images: ['https://media.invalid/a.png', 'https://media.invalid/b.png'], videos: ['https://media.invalid/a.mp4'], audios: ['https://media.invalid/a.png'] };
  assert.throws(() => plugin.buildSubmitRequest(context({ ...dup })), /素材链接不能重复/);
  assert.throws(() => plugin.buildSubmitRequest(context({ images: ['https://media.invalid/a.png', 'https://media.invalid/a.png'] })), /素材链接不能重复/);
  assert.throws(() => plugin.buildSubmitRequest(context({ prompt: undefined, content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'https://media.invalid/a.png' } }, { type: 'video_url', video_url: { url: 'https://media.invalid/a.png' } }] })), /素材链接不能重复/);
  const unique = plugin.buildSubmitRequest(context({ images: ['https://media.invalid/a.png'], videos: ['https://media.invalid/a.mp4'] })).body;
  assert.deepEqual(unique.reference_images, ['https://media.invalid/a.png']);
  const staticShot = plugin.buildSubmitRequest(context({ first_image: ['https://media.invalid/same.png'], last_image: ['https://media.invalid/same.png'] })).body;
  assert.deepEqual(staticShot.first_image, ['https://media.invalid/same.png']);
  assert.deepEqual(staticShot.last_image, ['https://media.invalid/same.png']);
});

test('accepts the canvas newapi-channel-1 input/parameters envelope as the flat contract', () => {
  const envelope = { input: { prompt: 'A quiet scene', media: [
    { type: 'reference_image', url: 'https://media.invalid/image.png' },
    { type: 'reference_video', url: 'https://media.invalid/video.mp4' },
    { type: 'reference_voice', url: 'https://media.invalid/audio.mp3' },
  ] }, parameters: { resolution: '720P', ratio: '9:16', duration: 8, watermark: false } };
  const out = plugin.buildSubmitRequest(context({ prompt: undefined, ...envelope }));
  assert.equal(out.body.model, 'sd_2.0_mini_discount');
  assert.equal(out.body.prompt, 'A quiet scene');
  assert.equal(out.body.duration, 8);
  assert.equal(out.body.resolution, '720p');
  assert.equal(out.body.aspect_ratio, '9:16');
  assert.equal(out.body.watermark, undefined);
  assert.deepEqual(out.body.reference_images, ['https://media.invalid/image.png']);
  assert.deepEqual(out.body.reference_videos, ['https://media.invalid/video.mp4']);
  assert.deepEqual(out.body.reference_audios, ['https://media.invalid/audio.mp3']);
  const usage = plugin.extractUsage(context({ prompt: undefined, ...envelope }));
  assert.equal(usage.has_reference_video, 'yes');
  assert.equal(usage.resolution, '720p');
  // The live failure: a plain text prompt in the envelope is accepted and defaults apply.
  const plain = plugin.buildSubmitRequest(context({ prompt: undefined, input: { prompt: 'A quiet scene' }, parameters: { resolution: '480P', ratio: '16:9', duration: 5 } })).body;
  assert.deepEqual(plain, { model: 'sd_2.0_mini_discount', prompt: 'A quiet scene', duration: 5, resolution: '480p', aspect_ratio: '16:9', generate_audio: true, return_last_frame: false, output_format: 'mp4' });
  // Keyframes map onto the array fields; 2.5 follows the frame image.
  const frames = plugin.buildSubmitRequest(context({ prompt: undefined, input: { prompt: 'morph', media: [{ type: 'first_frame', url: 'https://media.invalid/first.png' }, { type: 'last_frame', url: 'https://media.invalid/last.png' }] }, parameters: { duration: 5 } })).body;
  assert.deepEqual(frames.first_image, ['https://media.invalid/first.png']);
  assert.deepEqual(frames.last_image, ['https://media.invalid/last.png']);
  const sd25 = plugin.buildSubmitRequest(context({ prompt: undefined, input: { prompt: 'morph', media: [{ type: 'first_frame', url: 'https://media.invalid/first.png' }] }, parameters: { duration: 10, ratio: '16:9', resolution: '1080P' } }, 'Seedance2.5-N16')).body;
  assert.equal(sd25.model, 'sd_2.5_discount_v1');
  assert.equal(sd25.aspect_ratio, 'adaptive');
  assert.equal(sd25.resolution, '1080p');
  // decodeRequest validates the same envelope before the task is stored.
  const decoded = plugin.protocols.openai_video.decodeRequest({ model: 'Seedance2.0-mini-N16', body: { kind: 'json', value: { model: 'Seedance2.0-mini-N16', ...envelope } } });
  assert.equal(decoded.kind, 'submit');
  assert.deepEqual(plugin.buildSubmitRequest({ ...context(), requestBody: decoded.requestBody }).body.reference_videos, ['https://media.invalid/video.mp4']);
  // Rejections stay in force before any paid submission.
  const legacy = (input, parameters) => ({ prompt: undefined, input, parameters });
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ media: [] }, {}))), /提示词不能为空/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x', media: [{ type: 'poster', url: 'https://media.invalid/a.png' }] }, {}))), /不支持的素材类型/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x', media: [{ type: 'reference_image', url: 'data:image/png;base64,AAAA' }] }, {}))), /HTTPS公开链接/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { seed: 7 }))), /不支持的parameters字段/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { duration: 99 }))), /生成时长超出/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { resolution: '4K' }))), /不支持所选分辨率/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x', media: [{ type: 'first_frame', url: 'https://media.invalid/a.png' }, { type: 'last_frame', url: 'https://media.invalid/b.png' }, { type: 'reference_image', url: 'https://media.invalid/c.png' }] }, {}))), /不能混用/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x', media: [{ type: 'last_frame', url: 'https://media.invalid/b.png' }] }, {}))), /必须连接首帧/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x', media: [{ type: 'reference_voice', url: 'https://media.invalid/a.mp3' }] }, {}))), /参考音频必须搭配/);
  assert.throws(() => plugin.buildSubmitRequest(context({ input: { prompt: 'x' }, parameters: {} })), /平铺字段混用/);
  assert.throws(() => plugin.buildSubmitRequest(context({ prompt: undefined, input: { prompt: 'x' } })), /不支持的生成参数：input/);
  assert.throws(() => plugin.buildSubmitRequest(context({ prompt: undefined, parameters: { duration: 5 } })), /不支持的生成参数：parameters/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { watermark: 'yes' }))), /watermark必须是布尔值/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { watermark: true }))), /不支持自定义水印/);
  // The canvas protocol always sends prompt_extend and watermark; neither option exists here.
  const canvasDefaults = plugin.buildSubmitRequest(context(legacy({ prompt: 'A quiet scene' }, { resolution: '480p', ratio: '16:9', duration: 5, watermark: false, prompt_extend: false, generate_audio: false }))).body;
  assert.equal(canvasDefaults.prompt, 'A quiet scene');assert.equal(canvasDefaults.generate_audio, false);
  assert.equal(canvasDefaults.watermark, undefined);assert.equal(canvasDefaults.prompt_extend, undefined);
  const nullFlags = plugin.buildSubmitRequest(context(legacy({ prompt: 'A quiet scene' }, { duration: 5, watermark: null, prompt_extend: null }))).body;
  assert.equal(nullFlags.generate_audio, true);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { prompt_extend: true }))), /智能扩写/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { prompt_extend: 'yes' }))), /必须是布尔值/);
  assert.throws(() => plugin.buildSubmitRequest(context(legacy({ prompt: 'x' }, { generate_audio: 'yes' }))), /generate_audio必须是布尔值/);
  const hyphenated = plugin.buildSubmitRequest(context(legacy({ prompt: 'morph', media: [{ type: 'first-frame', url: 'https://media.invalid/first.png' }] }, { duration: 5 }))).body;
  assert.deepEqual(hyphenated.first_image, ['https://media.invalid/first.png']);
});
