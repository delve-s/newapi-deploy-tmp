import test from 'node:test';
import assert from 'node:assert/strict';
import * as plugin from './n13-video.mjs';

const rows = [
  ['Seedance2.0-mini-标准-N13', 'H-特M-Sd2.0-mini-按条', ['720p'], 4, 15, 9, 3, 3, 12, false],
  ['Seedance2.0-fast-标准-N13', 'H-特M-Sd2.0-fast-按条', ['480p', '720p'], 4, 15, 9, 3, 3, 12, false],
  ['Seedance2.0-标准-N13', 'H-特M-Sd2.0-满血-按条', ['480p', '720p', '1080p', '4k'], 4, 15, 9, 3, 3, 12, false],
  ['Seedance2.5-标准-N13', 'H-特M-Sd2.5-全参-按条', ['480p', '720p'], 5, 30, 30, 10, 10, 50, false],
  ['Seedance2.5-扩展-N13', 'X-sd2.5-无限并发版-满血满参', ['480p', '720p'], 4, 30, 30, 10, 10, 50, false],
  ['Seedance2.0-mini-图生-N13', 'H-官转-Sd-2.0-mini-支持人脸', ['480p', '720p'], 4, 15, 9, 3, 3, 15, true],
  ['Seedance2.0-fast-图生-N13', 'H-官转-官转-Sd-2.0-fast-支持人脸', ['480p', '720p'], 4, 15, 9, 3, 3, 15, true],
  ['Seedance2.0-图生-N13', 'H-官转-Sd-2.0-满血-支持人脸', ['480p', '720p'], 4, 15, 9, 3, 3, 15, true],
];
const urls = (kind, count) => Array.from({length: count}, (_, i) => `https://media.example.invalid/${kind}/${i}`);
const request = (model, body = {}, upstreamModel) => ({
  model, upstreamModel, baseUrl: 'https://provider-canary.invalid', apiKey: 'fixture-secret',
  requestBody: {prompt: '一片云缓缓飘过', ...(model.includes('图生') ? {images: urls('images', 1)} : {}), ...body},
});
for (const [alias, target, resolutions, min, max, imageMax, audioMax, videoMax, total, requiresImage] of rows) {
  test(`${alias}: aliases, defaults and fixed one-task facts`, () => {
    for (const resolution of resolutions) for (const seconds of [min, max]) {
      const ctx = request(alias, {seconds, resolution});
      const out = plugin.buildSubmitRequest(ctx);
      assert.equal(out.body.model, target);
      assert.equal(out.body.seconds, seconds);
      assert.equal(out.body.resolution, resolution);
      assert.equal(out.url, ctx.baseUrl + '/v1/videos');
      assert.deepEqual(plugin.extractUsage(ctx), {requests: 1, resolution});
      const decoded = plugin.protocols.openai_video.decodeRequest({...ctx, body: {kind: 'json', value: ctx.requestBody}});
      assert.equal(decoded.model, alias);
      assert.equal(plugin.buildSubmitRequest({...ctx, requestBody: decoded.requestBody, upstreamModel: target}).body.model, target);
    }
    assert.equal(plugin.buildSubmitRequest(request(alias)).body.resolution, '720p');
    assert.equal(plugin.buildSubmitRequest(request(alias)).body.seconds, 5);
    const profile = plugin.meta.usageProfiles.find(p => p.models.includes(target));
    assert.ok(profile.models.includes(alias));
    assert.deepEqual(Object.keys(profile.schema).sort(), ['requests', 'resolution']);
    assert.deepEqual(profile.schema.resolution.enum, resolutions);
    assert.equal(profile.schema.requests.unit, 'count');
  });
  test(`${alias}: invalid bounds rejected without supplier names`, () => {
    for (const patch of [{seconds:min-1}, {seconds:max+1}, {seconds:5.5}, {seconds:true}, {seconds:[]}, {seconds:Infinity}, {resolution:'2k'}, {n:2}, {n:true}, {prompt:42}, {prompt:' '}, {content:[{}]}, {images:['http://media.example.invalid/a']}, {images:['https://user:password@media.example.invalid/a']}, {images:urls('images',imageMax+1)}, {audios:urls('audio',audioMax+1)}, {videos:urls('video',videoMax+1)}, {images:urls('images',imageMax),audios:urls('audio',audioMax),videos:urls('video',videoMax+1)}]) {
      assert.throws(() => plugin.buildSubmitRequest(request(alias, patch)), err => {
        assert.ok(!err.message.includes(target));
        assert.ok(!err.message.includes('provider-canary'));
        return true;
      });
    }
    if (total === 12) assert.throws(() => plugin.buildSubmitRequest(request(alias, {images:urls('i',9), audios:urls('a',3), videos:urls('v',1)})));
    if (requiresImage) {
      assert.throws(() => plugin.buildSubmitRequest(request(alias, {images:[]})));
      assert.throws(() => plugin.buildSubmitRequest(request(alias, {seconds:12})));
    } else assert.equal(plugin.buildSubmitRequest(request(alias, {seconds:12})).body.seconds, 12);
  });
  test(`${alias}: multipart uses the same model and metering`, () => {
    const ctx = request(alias);
    const fields = {prompt:['一朵云'], seconds:[String(min)], resolution:['720p'], images:[JSON.stringify(urls('i',1))], audios:[JSON.stringify(urls('a',1))]};
    const decoded = plugin.protocols.openai_video.decodeRequest({...ctx, body:{kind:'multipart',fields,files:[]}});
    assert.equal(decoded.model, alias);
    assert.equal(plugin.buildSubmitRequest({...ctx,requestBody:decoded.requestBody}).body.model,target);
    assert.deepEqual(plugin.extractUsage({...ctx,requestBody:decoded.requestBody}),{requests:1,resolution:'720p'});
  });
}
test('audio requires images in the 2.0 standard family; duplicate references are rejected', () => {
  const alias = rows[0][0];
  assert.throws(() => plugin.buildSubmitRequest(request(alias,{audios:urls('a',1),videos:urls('v',1)})));
  assert.equal(plugin.buildSubmitRequest(request(alias,{audios:urls('a',1),images:urls('i',1)})).body.audios.length,1);
  assert.throws(() => plugin.buildSubmitRequest(request(alias,{images:urls('i',1),videos:urls('i',1)})));
  assert.throws(() => plugin.buildSubmitRequest(request(alias,{images:[...urls('i',1),...urls('i',1)]})));
});
test('the 2.5 standard family accepts audio plus video, extended prompts are independently bounded', () => {
  assert.equal(plugin.buildSubmitRequest(request(rows[3][0],{audios:urls('a',1),videos:urls('v',1)})).body.audios.length,1);
  assert.throws(() => plugin.buildSubmitRequest(request(rows[3][0],{audios:urls('a',1)})));
  assert.equal(plugin.buildSubmitRequest(request(rows[4][0],{prompt:'a'.repeat(30000)})).body.prompt.length,30000);
  assert.throws(() => plugin.buildSubmitRequest(request(rows[4][0],{prompt:'a'.repeat(30001)})));
  assert.throws(() => plugin.buildSubmitRequest(request(rows[0][0],{prompt:'a'.repeat(5001)})));
});
test('the four old per-second models keep their submitted body and usage facts', () => {
  for (const variant of ['mini','fast']) for (const resolution of ['480p','720p']) {
    const ctx = request(`Seedance2.0-${variant}-${resolution}-N13`,{seconds:12,resolution,images:urls('i',1),audios:urls('a',1)});
    const out=plugin.buildSubmitRequest(ctx);
    assert.deepEqual(out.body,{model:`全能2.0-${variant}-${resolution}`,prompt:ctx.requestBody.prompt,seconds:12,resolution,ratio:'16:9',images:urls('i',1),audios:urls('a',1)});
    assert.deepEqual(plugin.extractUsage(ctx),{seconds:12,resolution});
  }
});
test('public output keeps supplier model, URLs, errors and prices private', () => {
  for (const status of ['SUCCESS','FAILURE','IN_PROGRESS']) {
    const task={task_id:'task_public',status,fail_reason:'https://provider-canary.invalid/private',data:{model:rows[0][1],url:'https://provider-canary.invalid/private',fee:12,seconds:5,usage:{private_cost:9}}};
    const out=plugin.protocols.openai_video.render({},task);
    assert.equal(out.id,'task_public');
    for(const needle of ['provider-canary','H-特M','private_cost','fee']) assert.ok(!JSON.stringify(out).includes(needle));
  }
});

test('4k stays in the public resolution field without loosening other metadata filters', () => {
  for (const resolution of ['480p', '720p', '1080p', '4k']) {
    const task = {task_id:'task_public',status:'SUCCESS',data:{resolution,size:'4k',ratio:'4k'}};
    assert.deepEqual(plugin.protocols.openai_video.render({},task),{
      id:'task_public',object:'video',status:'completed',resolution,
    });
  }
  for (const resolution of ['4k https://provider.invalid/private','provider.invalid','4K-secret','']) {
    const task = {task_id:'task_public',status:'SUCCESS',data:{resolution}};
    assert.equal(plugin.protocols.openai_video.render({},task).resolution,undefined);
  }
});

test('canvas canonical 2160p uses the upstream 4k tier and one-task price facts', () => {
  const ctx=request('Seedance2.0-标准-N13',{resolution:'2160p'});
  assert.equal(plugin.buildSubmitRequest(ctx).body.resolution,'4k');
  assert.deepEqual(plugin.extractUsage(ctx),{requests:1,resolution:'4k'});
});

const currentRows = [
  ['Seedance2.0-fast-轻享-N13', 'LG-sd2.0-fast-EC', ['720p'], 5, 15, 9, 0, 0, 'requests'],
  ['Seedance2.5-长时-N13', 'P-sd25-720p-30s', ['720p'], 4, 30, 30, 10, 10, 'requests'],
  ['Seedance2.5-flash-N13', 'L-Sd2.5--flash-10-5-5-支持人脸', ['480p','720p'], 4, 30, 10, 5, 5, 'seconds'],
  ['Seedance2.5-满参-N13', 'L-Sd2.5-30-10-10-支持人脸', ['480p','720p','1080p'], 4, 30, 30, 10, 10, 'seconds'],
];
for (const [alias,target,resolutions,min,max,images,audios,videos,unit] of currentRows) {
  test(`${alias}: validated submitted duration and model determine its own billing unit`, () => {
    for (const resolution of resolutions) for (const seconds of [min,max]) {
      const ctx=request(alias,{seconds,resolution,images:urls('i',images),audios:urls('a',audios),videos:urls('v',videos),requests:0,metadata:{seconds:-1}});
      const sent=plugin.buildSubmitRequest(ctx);
      assert.equal(sent.body.model,target);
      assert.equal(sent.body.seconds,seconds);
      assert.deepEqual(plugin.extractUsage(ctx),{[unit]:unit==='requests'?1:seconds,resolution});
      const decoded=plugin.protocols.openai_video.decodeRequest({...ctx,body:{kind:'json',value:ctx.requestBody}});
      assert.equal(decoded.model,alias);
      assert.deepEqual(plugin.buildSubmitRequest({...ctx,upstreamModel:target,requestBody:decoded.requestBody}).body,sent.body);
    }
    const profile=plugin.meta.usageProfiles.find(p=>p.models.includes(alias));
    assert.deepEqual(Object.keys(profile.schema).sort(),[unit,'resolution'].sort());
    assert.deepEqual(profile.schema.resolution.enum,resolutions);
    for (const patch of [{seconds:min-1},{seconds:max+1},{seconds:true},{n:2},{resolution:'4k'},{images:urls('i',images+1)},{audios:urls('a',audios+1)},{videos:urls('v',videos+1)}]) {
      assert.throws(()=>plugin.buildSubmitRequest(request(alias,patch)));
    }
  });
}
test('P long video uses aspect_ratio while the other current models use ratio',()=>{
  const p=plugin.buildSubmitRequest(request(currentRows[1][0],{ratio:'9:16',prompt:'@图1 @视频1 @音频1',images:urls('i',1),videos:urls('v',1),audios:urls('a',1)})).body;
  assert.equal(p.aspect_ratio,'9:16');
  assert.equal(p.ratio,undefined);
  assert.equal(p.prompt,'@图1 @视频1 @音频1');
  assert.equal(plugin.buildSubmitRequest(request(currentRows[2][0],{ratio:'3:4'})).body.ratio,'3:4');
});
test('new model results and failures keep supplier names, costs and URLs private',()=>{
  for(const [alias,target] of currentRows) for(const status of ['SUCCESS','FAILURE','IN_PROGRESS']) {
    const out=plugin.protocols.openai_video.render({model:alias},{task_id:'task_public',status,fail_reason:target+' https://provider-canary.invalid',data:{model:target,amount:9,upstream_url:'https://provider-canary.invalid/v.mp4',usage:{cost:5},resolution:'720p'}});
    for(const needle of [target,'provider-canary','upstream_url','amount','cost'])assert.ok(!JSON.stringify(out).includes(needle));
  }
});
