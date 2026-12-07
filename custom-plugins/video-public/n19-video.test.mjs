import test from 'node:test';
import assert from 'node:assert/strict';

const plugin = await import(new URL('./n19-video.mjs', import.meta.url));
const MODEL = 'Seedance2.0-fast-按条-N19';
const ctx = (requestBody = {}, extra = {}) => ({ model: MODEL, baseUrl: 'https://supplier-canary.invalid', apiKey: 'fixture-provider-key', requestBody: { prompt: 'a walking cat', seconds: 5, resolution: '720p', ...requestBody }, ...extra });
const submit = (body, extra) => plugin.buildSubmitRequest(ctx(body, extra));
const img = n => `https://media.example/i${n}.png`;

test('N19 plugin exposes one public per-request identity', () => {
  assert.deepEqual(plugin.meta.models, [MODEL]);
  assert.equal(plugin.meta.version, '1.0.2');
  assert.equal(plugin.meta.fetchMode, 'per_task');
  assert.equal(plugin.meta.baseUrl, undefined);
});

test('text-to-video submits a task with the documented defaults and billing usage', () => {
  const out = submit({});
  assert.equal(out.url, 'https://supplier-canary.invalid/v1/tasks');
  assert.equal(out.method, 'POST');
  assert.equal(out.headers.Authorization, 'Bearer fixture-provider-key');
  assert.deepEqual(out.body, { model: 'scenepond-cs/seedance-2.0-fast/text-to-video', parameters: { prompt: 'a walking cat', aspect_ratio: '16:9', duration: 5, resolution: '720p' } });
  assert.deepEqual(plugin.extractUsage(ctx({})), { requests: 1, resolution: '720p' });
  assert.equal(plugin.extractUsage(ctx({}, { usagePurpose: 'billing_ratios' })), null);
  const custom = submit({ seconds: '15', aspect_ratio: '9:16' }).body.parameters;
  assert.equal(custom.duration, 15); assert.equal(custom.aspect_ratio, '9:16');
  assert.equal(submit({ ratio: 'Auto' }).body.parameters.aspect_ratio, 'adaptive');
  assert.equal(submit({ ratio: 'adaptive' }).body.parameters.aspect_ratio, 'adaptive');
});

test('only the per-request 720p tier is accepted', () => {
  for (const resolution of ['480p', '1080p', '4k', '2160p']) assert.throws(() => submit({ resolution }), /720p/);
  for (const seconds of [3, 16, 5.5, -1, true, '', 'abc']) assert.throws(() => submit({ seconds }), /duration/i);
  assert.throws(() => submit({ n: 2 }), /one video/i);
  assert.throws(() => submit({ aspect_ratio: '2:1' }), /aspect ratio/i);
  assert.throws(() => submit({ prompt: 'a'.repeat(2301) }), /prompt.*2300 characters/);
  assert.throws(() => submit({ prompt: '字'.repeat(2301) }), /2300 characters/);
  assert.equal(submit({ prompt: '字'.repeat(2300) }).body.parameters.prompt.length, 2300);
  assert.equal(submit({ prompt: '😀'.repeat(2300) }).body.parameters.prompt.length, 4600);
  assert.throws(() => submit({ prompt: '😀'.repeat(2301) }), /2300 characters/);
  assert.throws(() => submit({ parameters: { duration: 9 } }), /parameters/);
  assert.throws(() => plugin.buildSubmitRequest(ctx({}, { action: 'remix' })), /HTTPS/);
});

test('frames alone use image-to-video with explicit roles', () => {
  const pair = submit({ first_image: img(1), last_image: img(2) }).body;
  assert.equal(pair.model, 'scenepond-cs/seedance-2.0-fast/image-to-video');
  assert.deepEqual(pair.parameters.reference_assets, [{ url: img(1), role: 'first_frame' }, { url: img(2), role: 'last_frame' }]);
  const single = submit({ content: [{ type: 'text', text: 'a walking cat' }, { type: 'image_url', role: 'first_frame', image_url: { url: img(1) } }] }).body;
  assert.equal(single.model, 'scenepond-cs/seedance-2.0-fast/image-to-video');
  assert.deepEqual(single.parameters.reference_assets, [{ url: img(1), role: 'first_frame' }]);
  assert.throws(() => submit({ last_image: img(2) }), /first frame/i);
  assert.throws(() => submit({ references: [{ type: 'image', role: 'first_frame', source: img(1) }, { type: 'image', role: 'first_frame', source: img(2) }] }), /first frame/i);
  assert.throws(() => submit({ references: [{ type: 'video', role: 'first_frame', source: 'https://media.example/v.mp4' }] }), /Frame references must be images/i);
  // A frame may travel with ordinary references; the supplier keeps the explicit roles in reference-to-video.
  const mixedFields = submit({ first_image: img(1), images: [img(3)] }).body;
  assert.equal(mixedFields.model, 'scenepond-cs/seedance-2.0-fast/reference-to-video');
  assert.deepEqual(mixedFields.parameters.reference_assets, [{ url: img(3), role: 'reference', media_type: 'image' }, { url: img(1), role: 'first_frame', media_type: 'image' }]);
});

test('any ordinary reference media switches to reference-to-video with media types', () => {
  const out = submit({ images: [img(1), img(2)], videos: ['https://media.example/v.mp4'], audios: ['https://media.example/a.mp3'], first_image: img(9) }).body;
  assert.equal(out.model, 'scenepond-cs/seedance-2.0-fast/reference-to-video');
  assert.deepEqual(out.parameters.reference_assets, [
    { url: img(1), role: 'reference', media_type: 'image' }, { url: img(2), role: 'reference', media_type: 'image' },
    { url: 'https://media.example/v.mp4', role: 'reference', media_type: 'video' }, { url: 'https://media.example/a.mp3', role: 'reference', media_type: 'audio' },
    { url: img(9), role: 'first_frame', media_type: 'image' },
  ]);
  const content = [{ type: 'text', text: 'a walking cat' }, { type: 'image_url', role: 'reference_image', image_url: { url: img(1) } }, { type: 'video_url', role: 'reference_video', video_url: { url: 'https://media.example/v.mp4' } }];
  const decoded = plugin.protocols.openai_video.decodeRequest({ model: MODEL, body: { kind: 'json', value: { content } } });
  assert.equal(decoded.action, 'reference_to_video');
  assert.equal(plugin.protocols.openai_video.decodeRequest({ model: MODEL, body: { kind: 'json', value: { prompt: 'a walking cat', first_image: img(1) } } }).action, 'image_to_video');
  assert.equal(plugin.protocols.openai_video.decodeRequest({ model: MODEL, body: { kind: 'json', value: { prompt: 'a walking cat' } } }).action, 'text_to_video');
});

test('reference limits follow the published contract', () => {
  const many = n => Array.from({ length: n }, (_, i) => img(i));
  assert.equal(submit({ images: many(9) }).body.parameters.reference_assets.length, 9);
  assert.throws(() => submit({ images: many(10) }), /media type/i);
  assert.throws(() => submit({ videos: ['https://media.example/v1.mp4', 'https://media.example/v2.mp4', 'https://media.example/v3.mp4', 'https://media.example/v4.mp4'] }), /media type/i);
  assert.throws(() => submit({ images: many(9), videos: ['https://media.example/v1.mp4', 'https://media.example/v2.mp4', 'https://media.example/v3.mp4'], audios: ['https://media.example/a.mp3'] }), /Total reference/i);
  for (const bad of ['http://media.example/i.png', 'https://user:pass@media.example/i.png', 'ftp://media.example/i.png']) assert.throws(() => submit({ images: [bad] }), /HTTPS/i);
  assert.throws(() => submit({ images: [img(1), img(1)] }), /unique/i);
  assert.throws(() => submit({ audios: ['https://media.example/a.mp3'] }), /image or video/i);
  assert.equal(submit({ images: [img(1)], audios: ['https://media.example/a.mp3'] }).body.model, 'scenepond-cs/seedance-2.0-fast/reference-to-video');
  assert.throws(() => submit({ images: [img(1)], referenceImages: [img(2)] }), /one reference field/i);
  assert.throws(() => submit({ images: [img(1)], references: [{ type: 'image', source: img(2) }] }), /unified references/i);
  assert.throws(() => submit({ content: [{ type: 'text', text: 'a walking cat' }, { type: 'file_url', file_url: { url: img(1) } }] }), /content type/i);
  assert.throws(() => plugin.protocols.openai_video.decodeRequest({ model: MODEL, body: { kind: 'multipart', fields: { prompt: ['a walking cat'] }, files: [{ name: 'a.png' }] } }), /HTTPS/);
  const mp = plugin.protocols.openai_video.decodeRequest({ model: MODEL, body: { kind: 'multipart', fields: { prompt: ['a walking cat'], images: [JSON.stringify([img(2)])] }, files: [] } });
  assert.equal(mp.requestBody.model, MODEL);assert.deepEqual(mp.requestBody.references, [{ type: 'image', role: 'reference', source: img(2) }]);
  // The gateway feeds the decoded request back into submission and usage extraction.
  const decoded = plugin.protocols.openai_video.decodeRequest({ model: MODEL, body: { kind: 'json', value: { prompt: 'a walking cat', seconds: 9, ratio: 'Auto', first_image: img(1), images: [img(2)] } } });
  const round = plugin.buildSubmitRequest({ ...ctx(), requestBody: decoded.requestBody }).body;
  assert.equal(round.model, 'scenepond-cs/seedance-2.0-fast/reference-to-video');
  assert.deepEqual(round.parameters.reference_assets, [{ url: img(2), role: 'reference', media_type: 'image' }, { url: img(1), role: 'first_frame', media_type: 'image' }]);
  assert.deepEqual(plugin.extractUsage({ ...ctx(), requestBody: decoded.requestBody }), { requests: 1, resolution: '720p' });
});

test('task ids, states and content delivery follow the supplier task API', () => {
  const body = { task_id: 'task_EXAMPLE', status: 'queued', links: { self: '/v1/tasks/task_EXAMPLE' } };
  assert.equal(plugin.parseSubmitResponse(ctx(), { body }).taskId, 'task_EXAMPLE');
  assert.deepEqual(plugin.parseSubmitResponse(ctx(), { body }).taskData, body);
  for (const [status, expected] of [['queued', 'QUEUED'], ['processing', 'IN_PROGRESS'], ['succeeded', 'SUCCESS'], ['failed', 'FAILURE']]) assert.equal(plugin.parseTaskResult({ taskId: body.task_id }, { ...body, status }).status, expected);
  assert.equal(plugin.parseTaskResult({ taskId: body.task_id }, { ...body, status: 'failed', error: { code: 'input_media_unavailable', message: 'Reference media could not be downloaded' } }).reason, 'Reference media could not be downloaded');
  assert.throws(() => plugin.parseTaskResult({ taskId: 'another-id' }, body), /mismatch/i);
  assert.deepEqual(plugin.listArtifacts({ status: 'SUCCESS' }), [{ key: 'video', type: 'video', mimeType: 'video/mp4' }]);
  assert.deepEqual(plugin.listArtifacts({ status: 'FAILURE' }), []);
  const q = plugin.buildQueryRequest({ ...ctx(), taskId: 'opaque/id:123' });
  assert.equal(q.url, 'https://supplier-canary.invalid/v1/tasks/opaque%2Fid%3A123');
  const d = plugin.buildContentRequest({ ...ctx(), upstreamTaskId: 'opaque/id:123', artifactKey: 'video', clientRequest: { method: 'HEAD' } });
  assert.equal(d.url, 'https://supplier-canary.invalid/v1/tasks/opaque%2Fid%3A123/artifacts/video/content');
  assert.equal(d.method, 'HEAD');
  assert.equal(d.headers.Authorization, 'Bearer fixture-provider-key');
  assert.throws(() => plugin.buildContentRequest({ ...ctx(), artifactKey: 'audio' }), /artifact_not_found/);
});

test('public projection never carries supplier links, errors or identities', () => {
  for (const status of ['SUCCESS', 'FAILURE', 'IN_PROGRESS']) {
    const task = { task_id: 'task_public', model: MODEL, status, fail_reason: 'supplier-canary.invalid secret', data: { model: 'scenepond-cs/seedance-2.0-fast/text-to-video', links: { artifacts: '/v1/tasks/x/artifacts' }, url: 'https://supplier-canary.invalid/video', seconds: 9, resolution: '720p', usage: { requests: 1 } } };
    const out = plugin.protocols.openai_video.render({ model: MODEL }, task);
    assert.equal(out.id, 'task_public'); assert.equal(out.model, MODEL);
    assert.equal(out.seconds, 9); assert.equal(out.resolution, '720p');
    for (const s of ['supplier-canary', 'secret', 'scenepond', 'links', 'artifacts', 'usage']) assert.ok(!JSON.stringify(out).includes(s), s);
    if (status === 'FAILURE') assert.equal(out.error.code, 'video_generation_failed');
  }
});