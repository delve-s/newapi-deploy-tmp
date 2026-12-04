import test from 'node:test';
import assert from 'node:assert/strict';

const n13 = await import('./n13-video.mjs');
const vendor = await import('./vendor-video.mjs');

const BASE = 'https://supplier-secret.invalid', KEY = 'fixture-provider-key';
const FAST = 'Seedance2.0-fast-轻享-N13', LONG = 'Seedance2.5-长时-N13';
// Pilot config for the N13 channel: per-model limits keyed by public model name.
export const N13_CONFIG = {
  durationMin: { [FAST]: 5, [LONG]: 4 }, durationMax: { [FAST]: 15, [LONG]: 30 },
  resolutions: { [FAST]: '720p', [LONG]: '720p' },
  maxImages: { [FAST]: 9, [LONG]: 30 }, maxAudios: { [FAST]: 0, [LONG]: 10 }, maxVideos: { [FAST]: 0, [LONG]: 10 }, maxTotal: { [FAST]: 9, [LONG]: 50 },
  modelRatioField: { [LONG]: 'aspect_ratio' }, billingUnit: { [FAST]: 'requests', [LONG]: 'requests' }
};
const UP = { [FAST]: 'LG-sd2.0-fast-EC', [LONG]: 'P-sd25-720p-30s' };
const ctx13 = (model, body, extra = {}) => ({ baseUrl: BASE, apiKey: KEY, model, upstreamModel: UP[model], requestBody: body, taskId: 'task_upstream_1', upstreamTaskId: 'task_upstream_1', clientRequest: { method: 'GET' }, ...extra });
const ctxV = (model, body, extra = {}) => ({ ...ctx13(model, body), ...extra, config: { ...N13_CONFIG, ...(extra.config || {}) } });
const IMG = n => Array.from({ length: n }, (_, i) => 'https://media.example/ref-' + i + '.png');
const VID = n => Array.from({ length: n }, (_, i) => 'https://media.example/v' + i + '.mp4');
const AUD = n => Array.from({ length: n }, (_, i) => 'https://media.example/a' + i + '.mp3');
const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));

test('parity with n13-video: submit descriptors for valid requests (both pilot models)', () => {
  const cases = [
    { prompt: 'a cat' }, { prompt: 'a cat', seconds: 8 }, { prompt: 'a cat', duration: 8 }, { prompt: 'a cat', resolution: '720p' }, { prompt: 'a cat', ratio: '9:16' }, { prompt: 'a cat', aspect_ratio: '1:1' },
    { prompt: 'a cat', images: IMG(1) }, { prompt: 'a cat', images: IMG(3), seconds: 12 }, { prompt: 'a cat', n: 1 }, { prompt: 'a cat', seconds: '7' },
  ];
  for (const model of [FAST, LONG]) for (const body of cases) same(n13.buildSubmitRequest(ctx13(model, body)), vendor.buildSubmitRequest(ctxV(model, body)));
  for (const body of [{ prompt: 'x', videos: VID(1), audios: AUD(1), images: IMG(2), seconds: 30 }, { prompt: 'x', images: IMG(30), seconds: 4 }, { prompt: 'x', seconds: 30 }]) same(n13.buildSubmitRequest(ctx13(LONG, body)), vendor.buildSubmitRequest(ctxV(LONG, body)));
  assert.equal(vendor.buildSubmitRequest(ctxV(LONG, { prompt: 'x' })).url, BASE + '/v1/videos');
  assert.equal('ratio' in vendor.buildSubmitRequest(ctxV(LONG, { prompt: 'x' })).body, false);
  assert.equal(vendor.buildSubmitRequest(ctxV(LONG, { prompt: 'x' })).body.aspect_ratio, '16:9');
});

test('parity with n13-video: invalid requests are rejected by both', () => {
  const bad = [{ prompt: 'x', n: 2 }, { prompt: 'x', n: true }, { prompt: 'x', seconds: 5, duration: 6 }, { prompt: 'x', seconds: 3 }, { prompt: '', prompt2: 1 }, { prompt: '   ' }, {}, 'text', [], { prompt: 'x', resolution: '480p' }, { prompt: 'x', resolution: '4k' }, { prompt: 'x', ratio: '7:3' }, { prompt: 'x', ratio: '16:9', aspect_ratio: '9:16' }, { prompt: 'x', images: 'not-array' }, { prompt: 'x', images: ['http://media.example/a.png'] }, { prompt: 'x', images: ['https://user:pw@media.example/a.png'] }, { prompt: 'x', images: [IMG(1)[0], IMG(1)[0]] }, { prompt: 'x', image: 'https://media.example/a.png' }, { prompt: 'x', content: 'abc' }];
  for (const model of [FAST, LONG]) for (const body of bad) { assert.throws(() => n13.buildSubmitRequest(ctx13(model, body)), undefined, 'n13 should reject ' + JSON.stringify(body)); assert.throws(() => vendor.buildSubmitRequest(ctxV(model, body)), undefined, 'vendor should reject ' + JSON.stringify(body)); }
  const longBad = [{ prompt: 'x', seconds: 31 }, { prompt: 'x', images: IMG(31) }, { prompt: 'x', videos: VID(11) }, { prompt: 'x', images: IMG(30), videos: VID(10), audios: AUD(11) }];
  for (const body of longBad) { assert.throws(() => n13.buildSubmitRequest(ctx13(LONG, body)), undefined, 'n13 should reject ' + JSON.stringify(body)); assert.throws(() => vendor.buildSubmitRequest(ctxV(LONG, body)), undefined, 'vendor should reject ' + JSON.stringify(body)); }
  const fastBad = [{ prompt: 'x', seconds: 16 }, { prompt: 'x', seconds: 4 }, { prompt: 'x', images: IMG(10) }, { prompt: 'x', videos: VID(1) }, { prompt: 'x', audios: AUD(1) }];
  for (const body of fastBad) { assert.throws(() => n13.buildSubmitRequest(ctx13(FAST, body))); assert.throws(() => vendor.buildSubmitRequest(ctxV(FAST, body))); }
});

test('parity with n13-video: usage, submit response, query, status parsing, artifacts list, public render', () => {
  for (const model of [FAST, LONG]) for (const body of [{ prompt: 'x' }, { prompt: 'x', seconds: 9, images: IMG(2) }]) {
    same(n13.extractUsage(ctx13(model, body)), vendor.extractUsage(ctxV(model, body)));
    same(n13.extractUsage(ctx13(model, body, { usagePurpose: 'billing_ratios' })), vendor.extractUsage(ctxV(model, body, { usagePurpose: 'billing_ratios' })));
    same(n13.buildQueryRequest(ctx13(model, body)), vendor.buildQueryRequest(ctxV(model, body)));
  }
  assert.equal(vendor.extractUsage(ctxV(FAST, { prompt: 'x', seconds: 9 })).requests, 1);
  assert.throws(() => n13.buildSubmitRequest(ctx13(FAST, { prompt: 'x' }, { action: 'remix' }))); assert.throws(() => vendor.buildSubmitRequest(ctxV(FAST, { prompt: 'x' }, { action: 'remix' })));
  assert.throws(() => n13.buildSubmitRequest(ctx13(FAST, { prompt: 'x' }, { files: [{ ref: 'f' }] }))); assert.throws(() => vendor.buildSubmitRequest(ctxV(FAST, { prompt: 'x' }, { files: [{ ref: 'f' }] })));
  const resp = body => ({ body });
  for (const body of [{ data: { id: 'task_abc', status: 'QUEUED' } }, { id: 'task_abc' }, { data: { task_id: 'task_def', foo: 1 } }]) same(n13.parseSubmitResponse(ctx13(FAST, {}), resp(body)), vendor.parseSubmitResponse(ctxV(FAST, {}), resp(body)));
  for (const body of [{ data: { id: 'abc' } }, { data: {} }, { id: 42 }, { data: { task_id: '' } }]) { assert.throws(() => n13.parseSubmitResponse(ctx13(FAST, {}), resp(body))); assert.throws(() => vendor.parseSubmitResponse(ctxV(FAST, {}), resp(body))); }
  for (const st of ['NOT_START', 'SUBMITTED', 'QUEUED', 'IN_PROGRESS', 'SUCCESS', 'FAILURE', 'UNKNOWN', 'weird', '']) for (const wrap of [b => b, b => ({ data: b })]) {
    const body = wrap({ task_id: 'task_upstream_1', status: st, progress: '50%', fail_reason: 'boom' });
    same(n13.parseTaskResult(ctx13(FAST, {}), body), vendor.parseTaskResult(ctxV(FAST, {}), body));
  }
  assert.throws(() => n13.parseTaskResult(ctx13(FAST, {}), { task_id: 'task_other' })); assert.throws(() => vendor.parseTaskResult(ctxV(FAST, {}), { task_id: 'task_other' }));
  same(n13.listArtifacts({ status: 'SUCCESS' }), vendor.listArtifacts({ status: 'SUCCESS' })); same(n13.listArtifacts({ status: 'FAILURE' }), vendor.listArtifacts({ status: 'FAILURE' }));
  const realFetch = globalThis.utils;
  globalThis.utils = { fetch: () => ({ status: 200, body: { data: { task_id: 'task_upstream_1', artifacts: [{ type: 'video', content_url: BASE + '/v1/tasks/task_upstream_1/artifacts/video/content?sig=1' }] } } }) };
  try { same(n13.buildContentRequest(ctx13(FAST, {}, { artifactKey: 'video' })), vendor.buildContentRequest(ctxV(FAST, {}, { artifactKey: 'video' }))); assert.equal(vendor.buildContentRequest(ctxV(FAST, {}, { artifactKey: 'video' })).credentialless, true); assert.ok(!JSON.stringify(vendor.buildContentRequest(ctxV(FAST, {}, { artifactKey: 'video' }))).includes(KEY)); } finally { globalThis.utils = realFetch; }
  assert.throws(() => n13.buildContentRequest(ctx13(FAST, {}, { artifactKey: 'image' }))); assert.throws(() => vendor.buildContentRequest(ctxV(FAST, {}, { artifactKey: 'image' })));
  for (const task of [{ task_id: 'task_public', status: 'SUCCESS', data: { seconds: 5, resolution: '720p', ratio: '16:9', content_url: 'https://cdn.example/v.mp4', usage: { total_tokens: 3 } } }, { task_id: 'task_public', status: 'FAILURE', data: { fail_reason: 'x' } }, { task_id: 'task_public', status: 'IN_PROGRESS', data: { progress: '40%' } }]) same(n13.protocols.openai_video.render({}, task), vendor.protocols.openai_video.render({}, task));
});

test('config drives the dialect: duration field, ratio field, paths, content modes', () => {
  const c = (config) => ctxV(FAST, { prompt: 'x', seconds: 6 }, { config });
  assert.equal('duration' in vendor.buildSubmitRequest(c({ durationField: 'duration' })).body, true);
  assert.equal('seconds' in vendor.buildSubmitRequest(c({ durationField: 'duration' })).body, false);
  assert.equal(vendor.buildSubmitRequest(c({ ratioField: 'aspect_ratio' })).body.aspect_ratio, '16:9');
  assert.equal(vendor.buildSubmitRequest(c({ submitPath: '/internal/v1/videos' })).url, BASE + '/internal/v1/videos');
  assert.equal(vendor.buildQueryRequest(c({ queryPath: '/v1/videos/{id}' })).url, BASE + '/v1/videos/task_upstream_1');
  assert.equal(vendor.buildContentRequest(ctxV(FAST, {}, { config: { ...N13_CONFIG, contentMode: 'canonical_endpoint', contentPath: '/v1/videos/{id}/content' }, artifactKey: 'video' })).url, BASE + '/v1/videos/task_upstream_1/content');
  const stored = vendor.buildContentRequest(ctxV(FAST, { prompt: 'x' }, { config: { ...N13_CONFIG, contentMode: 'stored_credentialless' }, artifactKey: 'video', data: { content_url: 'https://cdn.example/v.mp4?sig=1' } }));
  assert.deepEqual(stored, { url: 'https://cdn.example/v.mp4?sig=1', method: 'GET', credentialless: true });
  assert.equal(vendor.extractUsage(c({ billingUnit: { [FAST]: 'seconds' } })).seconds, 6);
  assert.throws(() => vendor.buildSubmitRequest(c({ resolutions: { [FAST]: '480p' } })), /resolution/);
  assert.equal(vendor.buildSubmitRequest(ctxV('Seedance2.0-mini-标准-N13', { prompt: 'x', seconds: 5 })).body.model, 'Seedance2.0-mini-标准-N13');
});

test('no upstream detail in client-facing errors or public render', () => {
  const secrets = [BASE, 'supplier-secret', '/v1/videos', '/v1/tasks', '/artifacts', KEY, 'task_', 'LG-sd2.0', 'P-sd25'];
  const bodies = [{ prompt: 'x', seconds: 3 }, { prompt: 'x', resolution: '480p' }, { prompt: 'x', images: ['http://a.example/x.png'] }, { prompt: 'x', ratio: '7:3' }, { prompt: 'x', n: 2 }, { prompt: 'x', image: 'https://a.example/x.png' }];
  for (const model of [FAST, LONG]) for (const body of bodies) { let msg = ''; try { vendor.buildSubmitRequest(ctxV(model, body)); } catch (e) { msg = String(e.message); } assert.ok(msg, 'expected rejection'); for (const s of secrets) assert.ok(!msg.includes(s), 'error leaks "' + s + '": ' + msg); }
  for (const body of [{ data: { id: 'abc' } }, {}]) { let msg = ''; try { vendor.parseSubmitResponse(ctxV(FAST, {}), { body }); } catch (e) { msg = String(e.message); } assert.ok(msg && !msg.includes('task_') && !msg.includes(BASE)); }
  const out = vendor.protocols.openai_video.render({}, { task_id: 'task_public', status: 'SUCCESS', data: { content_url: 'https://cdn.example/v.mp4?sig=1', seconds: 5 } });
  assert.ok(!JSON.stringify(out).includes('cdn.example') && !JSON.stringify(out).includes('sig='));
});

test('meta: neutral identity, channelConfig schema, model list covers the N13 public names', () => {
  assert.equal(vendor.meta.key, 'vendor-video');
  assert.ok(!JSON.stringify(vendor.meta).includes(BASE) && !JSON.stringify(vendor.meta).includes('xdfd'));
  assert.ok(vendor.meta.channelConfig && vendor.meta.channelConfig.type === 'object');
  for (const k of ['submitPath', 'queryPath', 'contentMode', 'durationMin', 'resolutions', 'billingUnit', 'modelRatioField']) assert.ok(k in vendor.meta.channelConfig.properties, k);
  for (const m of [FAST, LONG]) assert.ok(vendor.meta.models.includes(m));
  assert.equal(vendor.meta.channelConfig.properties.contentMode.enum.length, 3);
});