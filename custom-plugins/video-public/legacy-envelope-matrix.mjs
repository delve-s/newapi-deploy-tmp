
// Regression matrix: every parameter combination must give the same upstream body (or the same
// rejection) through the canvas envelope (newapi-media-task input/parameters) and the flat contract.
// Usage: node legacy-envelope-matrix.mjs [path/to/model-catalog.json] [--channel CHANNEL_000056]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-envelope-matrix-'));
const load = async (file, name) => { const target = path.join(tmp, file); fs.writeFileSync(target, fs.readFileSync(path.join(here, file), 'utf8') + '\nexport { ' + name + ' as specs };\n'); return import(pathToFileURL(target).href); };
const n17 = await load('n17-video.mjs', 'models');
const n16 = await load('n16-video.mjs', 'specifications');
const args = process.argv.slice(2);
const catalogArg = args.find(a => !a.startsWith('--'));
const channelArg = args.includes('--channel') ? args[args.indexOf('--channel') + 1] : 'CHANNEL_000056';
let pub = [];
if (catalogArg) {
  const catalog = JSON.parse(fs.readFileSync(catalogArg, 'utf8'));
  pub = (catalog.data || catalog).channels.find(c => c.id === channelArg).models.filter(m => m.capability === 'video');
} else {
  // Without a catalog, cover the plugin's own model list and skip the canvas pre-check column.
  pub = [...Object.keys(n17.specs), ...Object.keys(n16.specs)].map(modelKey => ({ modelKey, capabilityConfig: { video: { references: { maxImages: 0, maxVideos: 0, maxAudios: 0, promptMaxChars: 0 }, duration: { min: 0, max: 0 }, resolutions: [], ratios: [] } } }));
}
const u = (kind, i) => 'https://media.example.invalid/' + kind + i + (kind === 'image' ? '.png' : kind === 'video' ? '.mp4' : '.mp3');
let seq = 0;
const media = (...kinds) => kinds.map((k, i) => ({ type: k.startsWith('first') ? 'first_frame' : k.startsWith('last') ? 'last_frame' : k === 'image' ? 'reference_image' : k === 'video' ? 'reference_video' : 'reference_voice', url: u(k.replace('first', 'image').replace('last', 'image').replace('voice', 'audio'), ++seq) }));
const CITE = { image: '@图', video: '@视频', audio: '@音频' };
function cited(ms, style = '@') { const c = { image: 0, video: 0, audio: 0 }; const parts = []; for (const m of ms) { const k = m.type === 'reference_image' ? 'image' : m.type === 'reference_video' ? 'video' : m.type === 'reference_voice' ? 'audio' : null; if (!k) continue; c[k]++; parts.push(style === '@' ? CITE[k] + c[k] : style === 'cn' ? '参考' + (k === 'image' ? '图' : k === 'video' ? '视频' : '音频') + c[k] : style === 'at-cn' ? '@参考' + (k === 'image' ? '图' : k === 'video' ? '视频' : '音频') + ' ' + c[k] : CITE[k] + c[k]); } return parts.join(' '); }
function envelope(model, prompt, ms, params) { const b = { model, input: { prompt }, parameters: params }; if (ms && ms.length) b.input.media = ms; return b; }
function flat(plugin, model, prompt, ms, params) {
  const is17 = plugin === n17; const b = { model, prompt, ...(is17 ? { seconds: params.duration, resolution: params.resolution, aspect_ratio: params.ratio } : { duration: params.duration, resolution: params.resolution, ratio: params.ratio }) };
  if (params.generate_audio !== undefined) b.generate_audio = params.generate_audio;
  const { duration, resolution, ratio, generate_audio } = params;
  if (ms && ms.length) {
    if (is17) { b.references = ms.map(m => ({ type: m.type === 'reference_image' || m.type === 'first_frame' || m.type === 'last_frame' ? 'image' : m.type === 'reference_video' ? 'video' : 'audio', role: m.type === 'first_frame' || m.type === 'last_frame' ? m.type : 'reference', source: m.url })); }
    else { const img = ms.filter(m => m.type === 'reference_image').map(m => m.url), vid = ms.filter(m => m.type === 'reference_video').map(m => m.url), aud = ms.filter(m => m.type === 'reference_voice').map(m => m.url); const first = ms.filter(m => m.type === 'first_frame').map(m => m.url), last = ms.filter(m => m.type === 'last_frame').map(m => m.url); if (img.length) b.images = img; if (vid.length) b.videos = vid; if (aud.length) b.audios = aud; if (first.length) b.first_image = first; if (last.length) b.last_image = last; }
  }
  return b;
}
function run(plugin, model, body) {
  const is17 = plugin === n17;
  const ctx = is17 ? { model, requestBody: body, baseUrl: 'https://supplier.invalid', apiKey: 'k' } : { model, requestBody: body, baseUrl: 'http://n16-safe-upstream:8080', apiKey: 'k', publicTaskId: 'task_x' };
  try { const out = plugin.buildSubmitRequest(ctx); let usage = null; try { usage = plugin.extractUsage(ctx); } catch (e) { usage = 'ERR ' + e.message; } return { ok: true, body: out.body, usage }; }
  catch (e) { return { ok: false, error: e.message }; }
}
const classify = msg => msg.replace(/\s+/g, ' ').trim();
// scenarios: [name, mediaBuilder, params, promptStyle]
const P = { duration: 5, resolution: '480p', ratio: '16:9', watermark: false, prompt_extend: false };
const S = [];
const add = (name, ms, params = {}, promptStyle = '@') => S.push({ name, ms: ms || [], params: { ...P, ...params }, promptStyle });
// --- text only: duration
for (const d of [1, 3, 4, 5, 15, 16, 30, 31, -1, '5', 5.5]) add('duration=' + d, [], { duration: d });
for (const r of ['480p', '720p', '1080p', '4k', '4K', '720P', '2160p', '2k']) add('resolution=' + r, [], { resolution: r });
for (const r of ['16:9', '9:16', '21:9', '1:1', '4:3', '3:4', 'auto', 'adaptive', 'Auto', '2.39:1']) add('ratio=' + r, [], { ratio: r });
for (const p of ['', '   ', 'a']) S.push({ name: 'prompt=' + JSON.stringify(p), ms: [], params: { ...P }, promptStyle: 'raw', raw: p });
for (const v of [false, true, null, 'yes']) add('prompt_extend=' + v, [], { prompt_extend: v });
for (const v of [false, true, null, 'yes']) add('watermark=' + v, [], { watermark: v });
for (const v of [false, true]) add('generate_audio=' + v, [], { generate_audio: v });
add('no prompt_extend/watermark keys', [], { prompt_extend: undefined, watermark: undefined });
// --- references
const refs = (spec) => spec.split('+').flatMap(k => media(k));
for (const [label, spec] of [['1img', 'image'], ['2img', 'image+image'], ['9img', 'image+image+image+image+image+image+image+image+image'], ['10img', 'image+image+image+image+image+image+image+image+image+image'], ['1vid', 'video'], ['3vid', 'video+video+video'], ['4vid', 'video+video+video+video'], ['1aud', 'voice'], ['3aud', 'voice+voice+voice'], ['4aud', 'voice+voice+voice+voice'], ['img+vid+aud', 'image+video+voice'], ['9img+3vid', 'image+image+image+image+image+image+image+image+image+video+video+video'], ['9img+3vid+1aud(13)', 'image+image+image+image+image+image+image+image+image+video+video+video+voice'], ['5img+5vid+2aud(12)', 'image+image+image+image+image+video+video+video+video+video+voice+voice'], ['aud only', 'voice'], ['vid only', 'video'], ['img+aud', 'image+voice'], ['img+vid', 'image+video']]) add(label, refs(spec));
add('img+vid+aud, citations none', refs('image+video+voice'), {}, 'none');
add('img+vid+aud, citations partial', refs('image+video+voice'), {}, 'partial');
add('img+vid+aud, citations 参考图 style', refs('image+video+voice'), {}, 'cn');
add('img+vid+aud, citations @参考图 style', refs('image+video+voice'), {}, 'at-cn');
add('img+vid+aud + ratio auto', refs('image+video+voice'), { ratio: 'auto' });
add('img+vid+aud + duration 15', refs('image+video+voice'), { duration: 15 });
add('img+vid+aud + resolution 4K', refs('image+video+voice'), { resolution: '4K' });
// --- frames
add('first only', media('first'));
add('last only', media('last'));
add('first+last', [...media('first'), ...media('last')]);
add('first+last + ref image', [...media('first'), ...media('last'), ...media('image')]);
add('first + ref video', [...media('first'), ...media('video')]);
add('two firsts', [...media('first'), ...media('first')]);
add('first + ratio auto', media('first'), { ratio: 'auto' });
add('first + ratio 16:9', media('first'), { ratio: '16:9' });
add('first + ratio adaptive', media('first'), { ratio: 'adaptive' });
add('first+last + duration 4', [...media('first'), ...media('last')], { duration: 4 });
// --- shapes
const shapeCases = [
  ['input only (no parameters)', { model: 'M', input: { prompt: 'x' } }],
  ['parameters only (no input)', { model: 'M', parameters: P }],
  ['flat prompt + envelope', { model: 'M', prompt: 'x', input: { prompt: 'y' }, parameters: P }],
  ['flat seconds + envelope', { model: 'M', seconds: 5, input: { prompt: 'y' }, parameters: P }],
  ['input null', { model: 'M', input: null, parameters: P }],
  ['input array', { model: 'M', input: [], parameters: P }],
  ['media not array', { model: 'M', input: { prompt: 'x', media: 'image' }, parameters: P }],
  ['media item bad type', { model: 'M', input: { prompt: 'x', media: [{ type: 'poster', url: u('image', 1) }] }, parameters: P }],
  ['hyphen roles', { model: 'M', input: { prompt: 'morph', media: [{ type: 'first-frame', url: u('image', 1) }] }, parameters: P }],
  ['data URL media', { model: 'M', input: { prompt: '@图1 x', media: [{ type: 'reference_image', url: 'data:image/png;base64,AAAA' }] }, parameters: P }],
  ['http media', { model: 'M', input: { prompt: '@图1 x', media: [{ type: 'reference_image', url: 'http://media.example/a.png' }] }, parameters: P }],
  ['duplicate URLs', { model: 'M', input: { prompt: '@图1 @图2 x', media: [{ type: 'reference_image', url: u('image', 1) }, { type: 'reference_image', url: u('image', 1) }] }, parameters: P }],
  ['reference_audio alias', { model: 'M', input: { prompt: '@图1 @音频1 x', media: [{ type: 'reference_image', url: u('image', 1) }, { type: 'reference_audio', url: u('audio', 1) }] }, parameters: P }],
  ['unknown parameter seed', { model: 'M', input: { prompt: 'x' }, parameters: { ...P, seed: 7 } }],
];
const models = pub.map(m => m.modelKey);
const rows = []; let mismatches = [];
for (const model of models) {
  const is17 = model.endsWith('-N17'); const plugin = is17 ? n17 : n16;
  const cfg = pub.find(m => m.modelKey === model).capabilityConfig.video; const R = cfg.references, D = cfg.duration;
  const canvasAllows = (ms, params, prompt) => {
    const c = { image: 0, video: 0, audio: 0 }; for (const m of ms) { const k = m.type === 'reference_image' || m.type === 'first_frame' || m.type === 'last_frame' ? 'image' : m.type === 'reference_video' ? 'video' : 'audio'; c[k]++; }
    const dur = Number(params.duration);
    return c.image <= R.maxImages && c.video <= R.maxVideos && c.audio <= R.maxAudios && Number.isInteger(dur) && dur >= D.min && dur <= D.max && (params.resolution === undefined || cfg.resolutions.includes(params.resolution)) && (params.ratio === undefined || cfg.ratios.includes(params.ratio)) && (prompt || '').length <= R.promptMaxChars;
  };
  for (const sc of S) {
    const prompt = sc.promptStyle === 'raw' ? sc.raw : sc.promptStyle === 'none' ? 'a walking cat' : sc.promptStyle === 'partial' ? '@图1 a walking cat' : cited(sc.ms, sc.promptStyle) + ' a walking cat';
    const flatPrompt = !is17 || sc.promptStyle === 'raw' || sc.promptStyle === 'none' || sc.promptStyle === 'partial' ? prompt : cited(sc.ms, '@') + ' a walking cat';
    const env = envelope(model, prompt, sc.ms, sc.params); const fl = flat(plugin, model, flatPrompt, sc.ms, sc.params);
    const a = run(plugin, model, env), b = run(plugin, model, fl);
    const envelopeOnly = /prompt_extend|watermark/.test(sc.name);
    const same = envelopeOnly || (a.ok === b.ok && (a.ok ? JSON.stringify(a.body) === JSON.stringify(b.body) && JSON.stringify(a.usage) === JSON.stringify(b.usage) : classify(a.error) === classify(b.error)));
    if (!same) mismatches.push({ model, scenario: sc.name, envelope: a.ok ? 'OK' : a.error, flat: b.ok ? 'OK' : b.error });
    rows.push({ model, scenario: sc.name, ok: a.ok, error: a.ok ? '' : classify(a.error), canvasAllows: catalogArg ? canvasAllows(sc.ms, sc.params, prompt) : null });
  }
  for (const [name, tpl] of shapeCases) {
    const env = JSON.parse(JSON.stringify(tpl).replace('"M"', JSON.stringify(model))); const a = run(plugin, model, env);
    // n16 has no unique-URL rule (pre-existing); every other malformed shape must be rejected.
    const expectAccept = /hyphen roles|reference_audio alias/.test(name) || (/duplicate URLs/.test(name) && !is17);
    if (a.ok !== expectAccept) mismatches.push({ model, scenario: 'shape: ' + name, envelope: a.ok ? 'OK' : a.error, expected: expectAccept ? 'accept' : 'reject' });
    rows.push({ model, scenario: 'shape: ' + name, ok: a.ok, error: a.ok ? '' : classify(a.error), canvasAllows: null });
  }
}
// report
const byModel = {}; for (const r of rows) { (byModel[r.model] ||= []).push(r); }
console.log('scenarios per model:', Object.values(byModel)[0].length, '| models:', models.length, '| envelope/flat mismatches:', mismatches.length);
for (const m of mismatches) console.log('MISMATCH', JSON.stringify(m));
const gap = rows.filter(r => r.ok === false && r.canvasAllows === true);
console.log('\n== canvas pre-check allows, gateway rejects (user-visible boundary) ==');
const seen = new Set(); for (const r of gap) { const k = r.scenario + ' => ' + r.error; if (seen.has(k)) continue; seen.add(k); console.log(' ', k, '| models:', [...new Set(gap.filter(x => x.scenario === r.scenario).map(x => x.model.replace('Seedance', '')))].join(',')); }
console.log('\n== rejected by both canvas and gateway (never reaches us) ==');
const seen2 = new Set(); for (const r of rows.filter(r => r.ok === false && r.canvasAllows === false)) { if (seen2.has(r.scenario)) continue; seen2.add(r.scenario); console.log(' ', r.scenario); }
console.log('\n== shape cases (must all be rejected) ==');
for (const r of rows.filter(r => r.scenario.startsWith('shape:'))) console.log(' ', r.ok ? 'ACCEPTED!!' : 'rejected', '|', r.model.replace('Seedance', ''), '|', r.scenario, '|', r.error.slice(0, 60));
process.exitCode = mismatches.length ? 1 : 0;
if (process.env.MATRIX_OUT) fs.writeFileSync(process.env.MATRIX_OUT, JSON.stringify({ mismatches, rows }, null, 1));
