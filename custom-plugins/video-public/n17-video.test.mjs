import test from 'node:test';
import assert from 'node:assert/strict';

const moduleURL = new URL('./n17-video.mjs', import.meta.url);
const plugin = await import(moduleURL);
const ctx = (requestBody = {}, extra = {}) => ({ model: 'Seedance2.0-mini-N17', baseUrl: 'https://supplier-canary.invalid', apiKey: 'fixture-provider-key', requestBody: { prompt: 'a walking cat', seconds: 5, resolution: '480p', ...requestBody }, ...extra });
const submit = (body, extra) => plugin.buildSubmitRequest(ctx(body, extra));

test('N17 plugin is available for the five public model identities', () => {
  assert.ok(plugin, 'N17 adapter has not been implemented');
  assert.deepEqual(plugin.meta.models, ['Seedance2.0-N17', 'Seedance2.0-fast-N17', 'Seedance2.0-mini-N17', 'Seedance2.5-N17', 'Seedance2.5-flash-N17']);
  assert.equal(plugin.meta.baseUrl, undefined);
});

test('2.5 models accept 4–30 seconds with only the five approved resolution tiers', () => {
  for (const [model, target, resolutions] of [
    ['Seedance2.5-N17', 'seedance2.5-A', ['480p', '720p', '1080p']],
    ['Seedance2.5-flash-N17', 'seedance2.5-flash-A', ['480p', '720p']],
  ]) {
    for (const resolution of resolutions) for (const seconds of [4, 30]) {
      const c = ctx({ seconds, resolution }, { model, upstreamModel: target });
      assert.equal(plugin.buildSubmitRequest(c).body.model, target);
      assert.deepEqual(plugin.extractUsage(c), { seconds, resolution });
    }
    for (const seconds of [3, 31, 4.5, -1, true]) assert.throws(() => submit({ seconds }, { model }), /duration/i);
    for (const resolution of ['4k', '2160p', '8k', ...(model.includes('flash') ? ['1080p'] : [])]) assert.throws(() => submit({ resolution }, { model }), /resolution/i);
    assert.throws(() => submit({ task_mode: 'extend' }, { model }), /task_mode/i);
    assert.throws(() => submit({ prompt: 'a'.repeat(10001) }, { model }), /prompt/i);
  }
  assert.equal(submit({ seconds: 30, aspect_ratio: '21:9' }, { model: 'Seedance2.5-N17' }).body.aspect_ratio, '21:9');
  assert.throws(() => submit({ aspect_ratio: '21:9' }, { model: 'Seedance2.5-flash-N17' }), /aspect ratio/i);
});

test('2.5 preserves every reference and citation at model-specific material limits', () => {
  for (const [model, counts] of [['Seedance2.5-N17', [30, 10, 10]], ['Seedance2.5-flash-N17', [10, 5, 5]]]) {
    const references = [], citations = [];
    for (const [i, type] of ['image', 'video', 'audio'].entries()) for (let n = 1; n <= counts[i]; n++) {
      references.push({ type, role: 'reference', source: `https://media.example/${type}-${n}` });
      citations.push(`@${['图', '视频', '音频'][i]}${n}`);
    }
    const c = ctx({ prompt: citations.join(' '), references, seconds: 30 }, { model });
    assert.deepEqual(plugin.buildSubmitRequest(c).body.references, references);
    const decoded = plugin.protocols.openai_video.decodeRequest({ model, body: { kind: 'json', value: c.requestBody } });
    assert.deepEqual(plugin.buildSubmitRequest({ ...c, requestBody: decoded.requestBody }).body.references, references);
    assert.throws(() => submit({ prompt: '@图1', references }, { model }), /reference/i);
    for (const [i, type] of ['image', 'video', 'audio'].entries()) {
      const tooMany = Array.from({ length: counts[i] + 1 }, (_, j) => ({ type, source: `https://media.example/${type}-${j}` }));
      assert.throws(() => submit({ references: tooMany }, { model }), /reference/i);
    }
  }
});

test('flat prompt_extend follows the same rule as the envelope: false is a no-op, true is refused', () => {
  const quiet = submit({ prompt_extend: false });
  assert.equal(quiet.body.prompt_extend, undefined);
  assert.equal(submit({ prompt_extend: null }).body.prompt_extend, undefined);
  assert.throws(() => submit({ prompt_extend: true }), /智能扩写/);
  assert.throws(() => submit({ prompt_extend: 'yes' }), /boolean/);
});

test('2.5 public projection keeps 30-second duration without disclosing supplier fields', () => {
  const task = { task_id: 'task_public', model: 'Seedance2.5-N17', status: 'SUCCESS', data: { seconds: 30, duration: 30, model: 'seedance2.5-A', upstream_url: 'https://supplier-canary.invalid/key' } };
  const out = plugin.protocols.openai_video.render({}, task);
  assert.equal(out.seconds, 30);
  assert.equal(out.duration, 30);
  // Standard clients fetch the finished video from the public content address; no other state exposes one.
  assert.equal(out.url, '/v1/videos/task_public/content');
  assert.equal(plugin.protocols.openai_video.render({}, { ...task, status: 'IN_PROGRESS' }).url, undefined);
  assert.equal(plugin.protocols.openai_video.render({}, { ...task, status: 'FAILURE' }).url, undefined);
  assert.ok(!JSON.stringify(out).includes('supplier-canary'));
  assert.ok(!JSON.stringify(out).includes('seedance2.5-A'));
  // The host's persisted TaskView need not carry a model identity on retrieval.
  assert.equal(plugin.protocols.openai_video.render({}, { ...task, model: undefined }).seconds, 30);
  assert.equal(plugin.protocols.openai_video.render({}, { ...task, data: { seconds: 31 } }).seconds, undefined);
});

test('maps public models privately and supports the eight priced resolution tiers', () => {
  for (const [name, target, resolutions] of [
    ['Seedance2.0-N17', 'seedance2.0-A', ['480p', '720p', '1080p', '4k']],
    ['Seedance2.0-fast-N17', 'seedance2.0-fast-A', ['480p', '720p']],
    ['Seedance2.0-mini-N17', 'seedance2.0-mini-A', ['480p', '720p']],
  ]) for (const resolution of resolutions) {
    const request = submit({ resolution }, { model: name, upstreamModel: target });
    assert.equal(request.url, 'https://supplier-canary.invalid/v1/videos');
    assert.equal(request.body.model, target);
    assert.equal(request.body.resolution, resolution);
    assert.deepEqual(plugin.extractUsage(ctx({ resolution }, { model: name, upstreamModel: target })), { seconds: 5, resolution });
  }
});

test('normalizes canvas URL arrays without losing audio, video or reference order', () => {
  const original = { prompt: '@图1 @音频1 @视频1', duration: '8', ratio: '9:16', images: ['https://media.example/image.png'], audios: ['https://media.example/audio.wav'], videos: ['https://media.example/video.mp4'] };
  const copy = structuredClone(original);
  const decoded = plugin.protocols.openai_video.decodeRequest({ model: 'Seedance2.0-mini-N17', body: { kind: 'json', value: original } });
  assert.equal(decoded.model, 'Seedance2.0-mini-N17');
  const c = ctx({}, { requestBody: decoded.requestBody });
  const request = plugin.buildSubmitRequest(c);
  assert.deepEqual(request.body.references, [
    { type: 'image', role: 'reference', source: original.images[0] },
    { type: 'video', role: 'reference', source: original.videos[0] },
    { type: 'audio', role: 'reference', source: original.audios[0] },
  ]);
  assert.equal(request.body.seconds, 8);
  assert.equal(request.body.aspect_ratio, '9:16');
  assert.equal(request.body.images, undefined);
  assert.deepEqual(original, copy);
  assert.deepEqual(plugin.extractUsage(c), { seconds: 8, resolution: '480p' });
});

test('canvas content transport preserves numbered image roles and all reference types', () => {
  const content = [{ type: 'text', text: '@图1 @视频1 @音频1' }, { type: 'image_url', role: 'reference_image', image_url: { url: 'https://media.example/i.png' } }, { type: 'video_url', role: 'reference_video', video_url: { url: 'https://media.example/v.mp4' } }, { type: 'audio_url', role: 'reference_audio', audio_url: { url: 'https://media.example/a.mp3' } }];
  const requestBody = { content, duration: 5, resolution: '720p', aspect_ratio: '16:9' };
  const out = plugin.buildSubmitRequest(ctx({}, { requestBody }));
  assert.equal(out.body.prompt, '@图1 @视频1 @音频1');
  assert.deepEqual(out.body.references.map(r => [r.type, r.role]), [['image', 'reference'], ['video', 'reference'], ['audio', 'reference']]);
  assert.equal(out.body.content, undefined);
  assert.deepEqual(plugin.extractUsage(ctx({}, { requestBody })), { seconds: 5, resolution: '720p' });
  assert.throws(() => plugin.buildSubmitRequest(ctx({}, { requestBody: { ...requestBody, prompt: 'different' } })), /prompt.*conflict/i);
});

test('accepts documented reference aliases and preserves frame roles', () => {
  assert.equal(submit({ prompt: '@图1', referenceImages: ['https://media.example/i.png'] }).body.references[0].type, 'image');
  const refs = [{ type: 'image', role: 'first_frame', source: 'https://media.example/start.png' }, { type: 'image', role: 'last_frame', source: 'https://media.example/end.png' }];
  const standard = { model: 'Seedance2.0-N17' };
  assert.deepEqual(submit({ references: refs, aspect_ratio: 'Auto' }, standard).body.references, refs);
  assert.equal(submit({ references: refs, aspect_ratio: 'Auto' }, standard).body.aspect_ratio, 'adaptive');
  assert.deepEqual(submit({ references: refs.slice(0, 1), aspect_ratio: 'Auto' }, standard).body.references, refs.slice(0, 1));
  assert.throws(() => submit({ references: [...refs, { type: 'image', role: 'reference', source: 'https://media.example/ref.png' }], aspect_ratio: 'Auto' }, standard), /frame.*mix/i);
  assert.throws(() => submit({ references: refs, aspect_ratio: 'Auto' }), /frame/i);
});

test('frame mode is enabled for every model except mini and always sends the adaptive ratio', () => {
  const start = { type: 'image', role: 'first_frame', source: 'https://media.example/start.png' };
  const end = { type: 'image', role: 'last_frame', source: 'https://media.example/end.png' };
  const frameModels = ['Seedance2.0-N17', 'Seedance2.0-fast-N17', 'Seedance2.5-N17', 'Seedance2.5-flash-N17'];
  for (const model of frameModels) {
    // A single first frame and a first/last pair are both accepted. A fixed ratio cannot be honoured in
    // frame mode, so Auto, adaptive and every explicit ratio reach the supplier as "adaptive".
    for (const ratio of [undefined, 'Auto', 'auto', 'adaptive', '16:9', '9:16']) {
      const patch = ratio === undefined ? {} : { aspect_ratio: ratio };
      const single = submit({ ...patch, references: [start] }, { model });
      assert.deepEqual(single.body.references, [start]);
      assert.equal(single.body.aspect_ratio, 'adaptive', model + ' ' + ratio);
      const pair = submit({ ...patch, references: [start, end] }, { model });
      assert.deepEqual(pair.body.references, [start, end]);
      assert.equal(pair.body.aspect_ratio, 'adaptive', model + ' ' + ratio);
    }
    // Canvas transports: frame fields and content roles both keep the frame semantics.
    assert.equal(submit({ first_image: start.source, last_image: end.source, ratio: '9:16' }, { model }).body.aspect_ratio, 'adaptive');
    const content = [{ type: 'text', text: 'a walking cat' }, { type: 'image_url', role: 'first_frame', image_url: { url: start.source } }];
    const transported = submit({ content, aspect_ratio: '16:9' }, { model }).body;
    assert.deepEqual(transported.references, [start]);
    assert.equal(transported.aspect_ratio, 'adaptive');
    assert.equal(plugin.protocols.openai_video.decodeRequest({ model, body: { kind: 'json', value: { content, aspect_ratio: '16:9' } } }).action, 'image_to_video');
    // A last frame alone, repeated frames and frames mixed with references are rejected before submission.
    for (const references of [[end], [start, { ...start, source: 'https://media.example/start-2.png' }], [start, end, { ...end, source: 'https://media.example/end-2.png' }], [start, end, { type: 'image', role: 'reference', source: 'https://media.example/ref.png' }]]) {
      assert.throws(() => submit({ references }, { model }), /frame/i);
    }
    assert.deepEqual(plugin.extractUsage(ctx({ references: [start], seconds: 6 }, { model })), { seconds: 6, resolution: '480p' });
  }
  // Mini is the one model the supplier refuses frame mode for: pairs and last frames stay rejected in every transport.
  for (const model of ['Seedance2.0-mini-N17']) {
    for (const patch of [{ references: [start, end] }, { references: [end] }, { first_image: start.source, last_image: end.source }, { last_image: end.source }]) {
      assert.throws(() => submit(patch, { model }), /frame/i);
    }
  }
  // Outside frame mode the fixed ratio lists still apply: adaptive is a frame-only supplier mode.
  for (const model of ['Seedance2.0-fast-N17', 'Seedance2.5-N17', 'Seedance2.5-flash-N17', 'Seedance2.0-mini-N17']) {
    assert.throws(() => submit({ aspect_ratio: 'adaptive' }, { model }), /aspect ratio/i);
    assert.throws(() => submit({ aspect_ratio: 'auto' }, { model }), /aspect ratio/i);
  }
});

test('mini submits a single start image as an ordinary reference with its citation', () => {
  const start = { type: 'image', role: 'first_frame', source: 'https://media.example/start.png' };
  const mini = { model: 'Seedance2.0-mini-N17' };
  const expected = [{ type: 'image', role: 'reference', source: start.source }];
  const out = submit({ references: [start], aspect_ratio: '16:9', prompt: 'a walking cat' }, mini).body;
  assert.deepEqual(out.references, expected);
  assert.equal(out.prompt, '@图1 a walking cat');
  assert.equal(out.aspect_ratio, '16:9');
  // Canvas transports: frame fields and content roles take the same reference path.
  const viaField = submit({ first_image: start.source, ratio: '9:16' }, mini).body;
  assert.deepEqual(viaField.references, expected);assert.equal(viaField.prompt, '@图1 a walking cat');assert.equal(viaField.aspect_ratio, '9:16');
  const content = [{ type: 'text', text: 'a walking cat' }, { type: 'image_url', role: 'first_frame', image_url: { url: start.source } }];
  assert.deepEqual(submit({ content }, mini).body.references, expected);
  assert.equal(plugin.protocols.openai_video.decodeRequest({ model: mini.model, body: { kind: 'json', value: { content } } }).action, 'image_to_video');
  // Existing references keep their numbers; the converted image is cited after them.
  const mixed = submit({ prompt: '@图1 a walking cat', references: [{ type: 'image', role: 'reference', source: 'https://media.example/ref.png' }, start] }, mini).body;
  assert.equal(mixed.prompt, '@图2 @图1 a walking cat');
  assert.deepEqual(mixed.references.map(r => [r.source, r.role]), [['https://media.example/ref.png', 'reference'], [start.source, 'reference']]);
  // An unreferenced ordinary reference is still rejected; only the converted image is cited automatically.
  assert.throws(() => submit({ prompt: 'a walking cat', references: [{ type: 'image', role: 'reference', source: 'https://media.example/ref.png' }, start] }, mini), /reference/i);
  // Reference submissions still need a fixed ratio: adaptive only exists in the supplier's frame mode.
  assert.throws(() => submit({ first_image: start.source, aspect_ratio: 'Auto' }, mini), /aspect ratio/i);
  // Frames stay frames on the frame-capable models: no silent conversion there.
  assert.deepEqual(submit({ references: [start] }, { model: 'Seedance2.0-fast-N17' }).body.references, [start]);
  assert.equal(submit({ references: [start] }, { model: 'Seedance2.0-fast-N17' }).body.aspect_ratio, 'adaptive');
  assert.deepEqual(plugin.extractUsage(ctx({ first_image: start.source, seconds: 6 }, mini)), { seconds: 6, resolution: '480p' });
});

test('requires valid numbered citations for each ordinary reference', () => {
  for (const prompt of ['no reference', '@图0', '@图01', '@图2']) assert.throws(() => submit({ prompt, images: ['https://media.example/i.png'] }), /reference/i);
  assert.equal(submit({ prompt: '@图片1 moves', images: ['https://media.example/i.png'] }).body.references.length, 1);
  assert.equal(submit({ seconds: 4 }, { model: 'Seedance2.0-N17' }).body.seconds, 4);
});

test('rejects invalid quantities before either billing or submission', () => {
  for (const seconds of [true, null, [], {}, 0, -1, 4, 16, 5.5, 'invalid', '']) {
    assert.throws(() => submit({ seconds }), /duration/i);
    assert.throws(() => plugin.extractUsage(ctx({ seconds })), /duration/i);
  }
  for (const patch of [{ seconds: 5, duration: 6 }, { n: 2 }, { n: true }, { resolution: '4k' }, { resolution: { toString: () => '480p' } }, { ratio: '16:9', aspect_ratio: '9:16' }]) assert.throws(() => submit(patch));
  assert.equal(submit({ seconds: '15' }).body.seconds, 15);
});

test('rejects oversized, ambiguous and invalid reference inputs rather than dropping them', () => {
  for (const patch of [
    { images: Array.from({ length: 10 }, (_, i) => `https://media.example/${i}.png`) },
    { audios: Array.from({ length: 4 }, (_, i) => `https://media.example/${i}.mp3`) },
    { videos: Array.from({ length: 4 }, (_, i) => `https://media.example/${i}.mp4`) },
    { images: ['https://media.example/i.png'], referenceImages: ['https://media.example/j.png'] },
    { references: [{ type: 'image', source: 'https://media.example/i.png' }], images: ['https://media.example/j.png'] },
    { images: ['http://media.example/i.png'] }, { images: ['https://secret@media.example/i.png'] },
    { images: ['https://media.example/i.png', 'https://media.example/i.png'] },
    { references: [{ type: 'video', role: 'first_frame', source: 'https://media.example/v.mp4' }] },
    { input: { media: [{ url: 'https://media.example/i.png' }] } },
  ]) assert.throws(() => submit(patch));
  assert.throws(() => submit({ images: Array.from({ length: 9 }, (_, i) => `https://media.example/${i}.png`), videos: ['https://media.example/v.mp4'], audios: ['https://media.example/a.mp3', 'https://media.example/b.mp3', 'https://media.example/c.mp3'] }), /total/i);
});

test('billing derives only normalized duration and resolution, not caller usage or metadata', () => {
  const c = ctx({ seconds: 10, usage: { seconds: 0 }, metadata: { duration: 0, resolution: '4k' }, billing_seconds: 0 });
  assert.deepEqual(plugin.extractUsage(c), { seconds: 10, resolution: '480p' });
  const body = plugin.buildSubmitRequest(c).body;
  assert.equal(body.metadata, undefined);
  assert.equal(body.usage, undefined);
  assert.equal(plugin.extractUsage({ ...c, usagePurpose: 'billing_ratios' }), null);
});

test('queries and downloads use authenticated canonical endpoints, never arbitrary returned URLs', () => {
  const q = plugin.buildQueryRequest({ ...ctx(), taskId: 'opaque/id:123' });
  assert.equal(q.url, 'https://supplier-canary.invalid/v1/videos/opaque%2Fid%3A123');
  const d = plugin.buildContentRequest({ ...ctx(), upstreamTaskId: 'opaque/id:123', artifactKey: 'video', clientRequest: { method: 'HEAD' }, data: { url: 'https://untrusted.invalid/key' } });
  assert.equal(d.url, q.url + '/content');
  assert.equal(d.method, 'HEAD');
  assert.equal(d.headers.Authorization, 'Bearer fixture-provider-key');
  assert.throws(() => plugin.buildContentRequest({ ...ctx(), artifactKey: 'audio' }), /artifact_not_found/);
});

test('parses opaque task IDs and common states while preserving the private snapshot', () => {
  const body = { id: 'opaque:id/long', status: 'queued', url: 'https://supplier-canary.invalid/private' };
  assert.equal(plugin.parseSubmitResponse(ctx(), { body }).taskId, body.id);
  assert.deepEqual(plugin.parseSubmitResponse(ctx(), { body }).taskData, body);
  for (const [status, expected] of [['queued', 'QUEUED'], ['in_progress', 'IN_PROGRESS'], ['completed', 'SUCCESS'], ['failed', 'FAILURE']]) assert.equal(plugin.parseTaskResult({ taskId: body.id }, { ...body, status }).status, expected);
  assert.throws(() => plugin.parseTaskResult({ taskId: 'another-id' }, body), /mismatch/i);
});

test('public task projection omits private IDs, URLs, models, charges, diagnostics and arbitrary usage', () => {
  for (const status of ['SUCCESS', 'FAILURE', 'IN_PROGRESS']) {
    const task = { task_id: 'task_public', model: 'Seedance2.0-N17', status, fail_reason: 'supplier-canary.invalid secret', data: { model: 'seedance2.0-A', id: 'private-opaque', url: 'https://supplier-canary.invalid/video', upstream_url: 'https://supplier-canary.invalid/video', metadata: { token: 'secret' }, seconds: 8, resolution: '720p', usage: { total_tokens: 10, charge: 2, provider: 'supplier-canary.invalid' } } };
    const original = structuredClone(task);
    const out = plugin.protocols.openai_video.render({}, task);
    assert.equal(out.id, 'task_public');
    assert.equal(out.seconds, 8);
    assert.equal(out.resolution, '720p');
    for (const s of ['supplier-canary', 'secret', 'seedance2.0-A', 'private-opaque', 'charge', 'upstream_url']) assert.ok(!JSON.stringify(out).includes(s));
    if (status === 'FAILURE') assert.equal(out.error.code, 'video_generation_failed');
    assert.deepEqual(task, original);
  }
});

test('accepts the canvas newapi-channel-1 input/parameters envelope as the flat contract', () => {
  const media = [
    { type: 'reference_image', url: 'https://media.example/ref.png' },
    { type: 'reference_video', url: 'https://media.example/ref.mp4' },
    { type: 'reference_voice', url: 'https://media.example/voice.mp3' },
  ];
  const envelope = { model: 'Seedance2.0-N17', input: { prompt: '@图1 @视频1 @音频1 a walking cat', media }, parameters: { resolution: '720P', ratio: '9:16', duration: 8, watermark: true } };
  // Envelope-only contexts: no flat defaults from the helper, exactly like the canvas sends.
  const lctx = (body, model) => ctx({ prompt: undefined, seconds: undefined, resolution: undefined, ...body }, { model });
  const decoded = plugin.protocols.openai_video.decodeRequest({ model: 'Seedance2.0-N17', body: { kind: 'json', value: envelope } });
  assert.equal(decoded.kind, 'submit');
  assert.equal(decoded.action, 'image_to_video');
  const body = plugin.buildSubmitRequest({ ...ctx({}, { model: 'Seedance2.0-N17' }), requestBody: decoded.requestBody }).body;
  assert.equal(body.model, 'seedance2.0-A');
  assert.equal(body.prompt, '@图1 @视频1 @音频1 a walking cat');
  assert.equal(body.seconds, 8);
  assert.equal(body.resolution, '720p');
  assert.equal(body.aspect_ratio, '9:16');
  assert.equal(body.watermark, undefined);
  assert.deepEqual(body.references, [
    { type: 'image', role: 'reference', source: 'https://media.example/ref.png' },
    { type: 'video', role: 'reference', source: 'https://media.example/ref.mp4' },
    { type: 'audio', role: 'reference', source: 'https://media.example/voice.mp3' },
  ]);
  // Usage is derived from the mapped values on every path (hold, submit, settlement).
  assert.deepEqual(plugin.extractUsage(lctx(envelope, 'Seedance2.0-N17')), { seconds: 8, resolution: '720p' });
  // The live failure: a plain text prompt in the envelope is accepted and defaults apply.
  const plain = plugin.buildSubmitRequest(lctx({ input: { prompt: 'a walking cat' }, parameters: { resolution: '480P', ratio: '16:9', duration: 5 } }, 'Seedance2.0-N17')).body;
  assert.deepEqual(plain, { model: 'seedance2.0-A', prompt: 'a walking cat', seconds: 5, resolution: '480p', aspect_ratio: '16:9' });
  // Keyframe roles keep the frame contract: adaptive ratio, first or first+last.
  const frames = plugin.buildSubmitRequest(lctx({ input: { prompt: 'morph', media: [{ type: 'first_frame', url: 'https://media.example/a.png' }, { type: 'last_frame', url: 'https://media.example/b.png' }] }, parameters: { resolution: '1080P', ratio: '16:9', duration: 4 } }, 'Seedance2.0-N17')).body;
  assert.equal(frames.aspect_ratio, 'adaptive');
  assert.deepEqual(frames.references.map(r => r.role), ['first_frame', 'last_frame']);
  // Mini has no frame mode: a single first frame becomes a cited reference.
  const mini = plugin.buildSubmitRequest(lctx({ input: { prompt: 'walk', media: [{ type: 'first_frame', url: 'https://media.example/a.png' }] }, parameters: { duration: 5 } }, 'Seedance2.0-mini-N17')).body;
  assert.equal(mini.prompt, '@图1 walk');
  assert.deepEqual(mini.references, [{ type: 'image', role: 'reference', source: 'https://media.example/a.png' }]);
  assert.equal(mini.resolution, '480p');
  assert.equal(mini.aspect_ratio, '16:9');
  // Rejections stay in force before any paid submission.
  const legacy = (input, parameters) => ({ input, parameters });
  const rejects = (input, parameters, model, pattern) => assert.throws(() => plugin.buildSubmitRequest(lctx(legacy(input, parameters), model)), pattern);
  rejects({ media: [] }, {}, 'Seedance2.0-N17', /nonempty prompt/i);
  rejects({ prompt: 'x', media: [{ type: 'poster', url: 'https://media.example/a.png' }] }, {}, 'Seedance2.0-N17', /media type/i);
  rejects({ prompt: 'x', media: [{ type: 'reference_image', url: 'http://media.example/a.png' }] }, {}, 'Seedance2.0-N17', /HTTPS/i);
  rejects({ prompt: 'x', media: [{ type: 'reference_image', url: 'https://media.example/a.png' }, { type: 'first_frame', url: 'https://media.example/b.png' }] }, {}, 'Seedance2.0-N17', /frame mode/i);
  rejects({ prompt: 'x' }, { seed: 7 }, 'Seedance2.0-N17', /parameter/i);
  rejects({ prompt: 'x' }, { duration: 99 }, 'Seedance2.0-N17', /duration/i);
  rejects({ prompt: 'x' }, { duration: 4 }, 'Seedance2.0-mini-N17', /duration/i);
  rejects({ prompt: 'x' }, { resolution: '4K' }, 'Seedance2.0-mini-N17', /resolution/i);
  rejects({ prompt: 'x' }, { watermark: 'yes' }, 'Seedance2.0-N17', /watermark/i);
  // The canvas protocol always sends prompt_extend and watermark; neither option exists here.
  const canvasDefaults = plugin.buildSubmitRequest(lctx({ input: { prompt: 'a walking cat' }, parameters: { resolution: '480P', ratio: '16:9', duration: 5, watermark: false, prompt_extend: false } }, 'Seedance2.0-N17')).body;
  assert.deepEqual(canvasDefaults, { model: 'seedance2.0-A', prompt: 'a walking cat', seconds: 5, resolution: '480p', aspect_ratio: '16:9' });
  const nullFlags = plugin.buildSubmitRequest(lctx({ input: { prompt: 'a walking cat' }, parameters: { duration: 5, watermark: null, prompt_extend: null } }, 'Seedance2.0-N17')).body;
  assert.equal(nullFlags.watermark, undefined);assert.equal(nullFlags.prompt_extend, undefined);
  rejects({ prompt: 'x' }, { prompt_extend: true }, 'Seedance2.0-N17', /智能扩写/);
  rejects({ prompt: 'x' }, { prompt_extend: 'yes' }, 'Seedance2.0-N17', /boolean/);
  rejects({ prompt: 'x' }, { watermark: null, prompt_extend: 'no' }, 'Seedance2.0-N17', /boolean/);
  rejects({ prompt: 'x' }, { generate_audio: true }, 'Seedance2.0-N17', /generate_audio/);
  // Canvas cites references as 参考图1 / 参考视频1 / 参考音频1; the supplier contract needs @图1 / @视频1 / @音频1.
  const media4 = [media[0], { type: 'reference_image', url: 'https://media.example.invalid/b.png' }, media[1], media[2]];
  const cited = plugin.buildSubmitRequest(lctx({ input: { prompt: '参考图1 与 参考视频 1、参考音频1 的风格，@参考图片 2 的色调，参考音色 1', media: media4 }, parameters: { duration: 8 } }, 'Seedance2.0-N17')).body;
  assert.equal(cited.prompt, '@图1 与 @视频1、@音频1 的风格，@图2 的色调，@音频1');
  const uncited = plugin.buildSubmitRequest(lctx({ input: { prompt: '参考图1 的风格' }, parameters: { duration: 5 } }, 'Seedance2.0-N17')).body;
  assert.equal(uncited.prompt, '参考图1 的风格');assert.equal(uncited.references, undefined);
  const hyphenated = plugin.buildSubmitRequest(lctx({ input: { prompt: 'morph', media: [{ type: 'first-frame', url: 'https://media.example/a.png' }, { type: 'last-frame', url: 'https://media.example/b.png' }] }, parameters: { duration: 4 } }, 'Seedance2.0-N17')).body;
  assert.deepEqual(hyphenated.references.map(r => r.role), ['first_frame', 'last_frame']);
  // Flat fields next to the envelope, or a half envelope, stay rejected as before.
  assert.throws(() => submit({ input: { prompt: 'x' }, parameters: {} }, { model: 'Seedance2.0-N17' }), /mix/i);
  assert.throws(() => submit({ input: { prompt: 'x' } }, { model: 'Seedance2.0-N17' }), /Unsupported video field: input/i);
  assert.throws(() => submit({ prompt: undefined, input: { prompt: 'x' } }, { model: 'Seedance2.0-N17' }), /nonempty prompt/i);
  assert.throws(() => submit({ prompt: undefined, parameters: { duration: 5 } }, { model: 'Seedance2.0-N17' }), /Unsupported video field|nonempty prompt/i);
});
