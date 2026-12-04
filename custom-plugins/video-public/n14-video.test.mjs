import test from 'node:test';
import assert from 'node:assert/strict';

const plugin = await import('./n14-video.mjs');
const COZE = 'https://space-video.coze.site/user/1/vod/video/x.mp4?auth_key=1796916883-abc-0-115';
const SAME = 'https://xingapi.top/api/v1/media-content/eyJwdXJwb3NlIjoi';
const ctx = (data, extra = {}) => ({ baseUrl: 'https://xingapi.top', apiKey: 'fixture-provider-key', upstreamTaskId: 'videoprep_fd43', artifactKey: 'video', data, clientRequest: { method: 'GET' }, ...extra });

test('N14 plugin is 1.1.6 and serves the T model', () => {
  assert.equal(plugin.meta.version, '1.1.6');
  assert.ok(plugin.meta.models.includes('seedance2.5-T-N14'));
});

test('content hook: a cross-origin stored result URL is fetched credentialless (upstream /content may 302 to a CDN)', () => {
  const r = plugin.buildContentRequest(ctx({ content_url: COZE, content: { video_url: COZE }, data: { content: { video_url: COZE } } }));
  assert.deepEqual(r, { url: COZE, method: 'GET', credentialless: true });
  assert.equal(build({ content: { video_url: COZE } }).url, COZE);
  assert.equal(build({ data: { content: { video_url: COZE } } }).url, COZE);
  function build(d) { return plugin.buildContentRequest(ctx(d)); }
});

test('content hook: same-origin or missing result URLs keep the authenticated canonical endpoint', () => {
  const canonical = 'https://xingapi.top/v1/videos/videoprep_fd43/content';
  for (const d of [undefined, null, {}, [], 'x', { content_url: SAME }, { content_url: '' }, { content_url: 'data:video/mp4;base64,AAAA' }, { content_url: 'https://space-video.coze.site/a b.mp4' }]) {
    const r = plugin.buildContentRequest(ctx(d));
    assert.equal(r.url, canonical);
    assert.equal(r.headers.Authorization, 'Bearer fixture-provider-key');
    assert.equal(r.credentialless, undefined);
  }
});

test('content hook: client HEAD is preserved and non-video artifacts are rejected', () => {
  assert.equal(plugin.buildContentRequest(ctx({ content_url: COZE }, { clientRequest: { method: 'HEAD' } })).method, 'HEAD');
  assert.equal(plugin.buildContentRequest(ctx({}, { clientRequest: { method: 'HEAD' } })).method, 'HEAD');
  assert.throws(() => plugin.buildContentRequest(ctx({}, { artifactKey: 'image' })), /artifact_not_found/);
});

test('public task view never exposes the stored result URL', () => {
  const out = plugin.protocols.openai_video.render({}, { task_id: 'task_public', status: 'SUCCESS', data: { content_url: COZE, seconds: 5, resolution: '720p' } });
  assert.equal(out.status, 'completed');
  assert.ok(!JSON.stringify(out).includes('coze.site'));
  assert.ok(!JSON.stringify(out).includes('auth_key'));
});