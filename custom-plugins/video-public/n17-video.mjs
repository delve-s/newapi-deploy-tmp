const models = {
  'Seedance2.0-N17': { target: 'seedance2.0-A', min: 4, max: 15, limits: { image: 9, video: 3, audio: 3, total: 12 }, resolutions: ['480p', '720p', '1080p', '4k'], ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'Auto'], frames: true },
  'Seedance2.0-fast-N17': { target: 'seedance2.0-fast-A', min: 5, max: 15, limits: { image: 9, video: 3, audio: 3, total: 12 }, resolutions: ['480p', '720p'], ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'], frames: true },
  'Seedance2.0-mini-N17': { target: 'seedance2.0-mini-A', min: 5, max: 15, limits: { image: 9, video: 3, audio: 3, total: 12 }, resolutions: ['480p', '720p'], ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'], frames: false, frameFallback: true },
  'Seedance2.5-N17': { target: 'seedance2.5-A', min: 4, max: 30, promptMax: 10000, limits: { image: 30, video: 10, audio: 10, total: 50 }, resolutions: ['480p', '720p', '1080p'], ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], frames: true },
  'Seedance2.5-flash-N17': { target: 'seedance2.5-flash-A', min: 4, max: 30, promptMax: 10000, limits: { image: 10, video: 5, audio: 5, total: 20 }, resolutions: ['480p', '720p'], ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'], frames: true },
};
const secondsSchema = { type: 'number', unit: 'second', description: { en: 'Video generation unit price', zh: '视频生成单价' } };
export const meta = {
  apiVersion: 1, key: 'n17-video', name: 'N17 视频', icon: 'text:N17',
  description: { en: 'N17 video task adapter', zh: 'N17 视频任务接口' },
  version: '1.4.2', author: { name: 'DelveSoul' },
  models: Object.keys(models), protocols: ['openai_video'], fetchMode: 'per_task',
  usageSchema: { seconds: secondsSchema, resolution: { enum: ['480p', '720p'], description: { en: 'Output video resolution', zh: '输出视频分辨率' } } },
  usageProfiles: Object.entries(models).map(([name, spec]) => ({ models: [name], schema: { seconds: secondsSchema, resolution: { enum: spec.resolutions, description: { en: 'Output video resolution', zh: '输出视频分辨率' } } } })),
};

function text(value) { return typeof value === 'string' ? value.trim() : ''; }
function base(ctx) { return text(ctx.baseUrl).replace(/\/+$/, '').replace(/\/v1$/, ''); }
function auth(ctx) { return { Authorization: 'Bearer ' + ctx.apiKey, 'User-Agent': 'Mozilla/5.0' }; }
function unwrap(body) { return body && body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : body || {}; }
// Canvas's built-in "newapi-channel-1" (NewAPI media task) protocol wraps the prompt, media and
// settings in input/parameters. Unwrap that envelope onto this adapter's flat contract first, so
// the same model limits, frame rules, reference citations and billing apply to catalog channels.
function unwrapLegacyEnvelope(req) {
  // Only the complete envelope is unwrapped; a stray input or parameters key stays rejected below.
  if (req.input === undefined || req.parameters === undefined) return req;
  if (!req.input || typeof req.input !== 'object' || Array.isArray(req.input) || !req.parameters || typeof req.parameters !== 'object' || Array.isArray(req.parameters)) throw new Error('Video input and parameters must be JSON objects');
  if (['prompt', 'content', 'references', 'images', 'videos', 'audios', 'referenceImages', 'referenceVideos', 'referenceAudios', 'first_image', 'last_image', 'seconds', 'duration', 'resolution', 'ratio', 'aspect_ratio'].some(key => req[key] !== undefined)) throw new Error('Do not mix the input/parameters envelope with flat video fields');
  for (const key of Object.keys(req.input)) if (!['prompt', 'media'].includes(key)) throw new Error('Unsupported video input field: ' + key);
  for (const key of Object.keys(req.parameters)) if (!['resolution', 'ratio', 'duration', 'watermark', 'prompt_extend', 'generate_audio'].includes(key)) throw new Error('Unsupported video parameter: ' + key);
  const out = { ...req };
  delete out.input;delete out.parameters;
  out.prompt = req.input.prompt;
  if (req.input.media !== undefined) {
    if (!Array.isArray(req.input.media)) throw new Error('Video input media must be an array');
    const roles = { reference_image: ['image', 'reference'], first_frame: ['image', 'first_frame'], last_frame: ['image', 'last_frame'], reference_video: ['video', 'reference'], reference_voice: ['audio', 'reference'], reference_audio: ['audio', 'reference'] };
    out.references = req.input.media.map(item => {
      const kind = item && typeof item === 'object' && !Array.isArray(item) && typeof item.type === 'string' ? item.type.replace(/-/g, '_') : '';
      const role = Object.prototype.hasOwnProperty.call(roles, kind) ? roles[kind] : undefined;
      if (!role) throw new Error('Unsupported video input media type: ' + String(item && item.type));
      return { type: role[0], role: role[1], source: item.url };
    });
    // The canvas protocol cites references as 参考图1 / 参考视频1 / 参考音频1; the supplier contract
    // requires @图1 / @视频1 / @音频1, so the canvas spelling is translated only when media is attached.
    // The canvas production writer normalises citations to 参考图1; an optional @ and spaces are tolerated.
    if (typeof out.prompt === 'string' && out.references.length) out.prompt = out.prompt
      .replace(/@?参考图片\s*([0-9]+)|@?参考图\s*([0-9]+)/g, (m, a, b) => '@图' + (a || b))
      .replace(/@?参考视频\s*([0-9]+)/g, '@视频$1')
      .replace(/@?参考音[频色]\s*([0-9]+)/g, '@音频$1');
  }
  const flag = name => { const value = req.parameters[name]; if (value !== undefined && value !== null && typeof value !== 'boolean') throw new Error(name + ' must be a boolean'); return value; };
  // The canvas always sends watermark and prompt_extend; neither option exists on this supplier.
  flag('watermark');
  if (flag('prompt_extend') === true) throw new Error('提示词智能扩写（prompt_extend）当前渠道暂不支持，请关闭后重试');
  if (req.parameters.generate_audio !== undefined && req.parameters.generate_audio !== null) out.generate_audio = req.parameters.generate_audio;
  if (req.parameters.resolution !== undefined) out.resolution = req.parameters.resolution;
  if (req.parameters.ratio !== undefined) out.aspect_ratio = req.parameters.ratio;
  if (req.parameters.duration !== undefined) out.seconds = req.parameters.duration;
  return out;
}
function normalize(req, model) {
  const entry = Object.entries(models).find(([name, spec]) => name === model || spec.target === model);
  if (!entry) throw new Error('The selected video model is not supported');
  const spec = entry[1];
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('The request must be a JSON object');
  req = unwrapLegacyEnvelope(req);
  if (req.content !== undefined) {
    if (!Array.isArray(req.content)) throw new Error('Video content must be an array');
    const refs = [], prompts = [];
    for (const item of req.content) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid video content item');
      if (item.type === 'text') {
        if (typeof item.text !== 'string') throw new Error('Invalid video prompt');
        prompts.push(item.text);continue;
      }
      const type = { image_url: 'image', video_url: 'video', audio_url: 'audio' }[item.type];
      if (!type) throw new Error('Unsupported video content type');
      const role = item.role === undefined || item.role === 'reference_' + type ? 'reference' : item.role;
      refs.push({ type, role, source: (item[item.type] || {}).url });
    }
    if (prompts.length !== 1 || req.prompt !== undefined && req.prompt !== prompts[0]) throw new Error('Video prompt fields conflict');
    if (['references', 'images', 'videos', 'audios', 'referenceImages', 'referenceVideos', 'referenceAudios', 'first_image', 'last_image'].some(k => req[k] !== undefined)) throw new Error('Do not mix video content with other reference fields');
    req = { ...req, prompt: prompts[0], references: refs };
    delete req.content;
  }
  if (typeof req.prompt !== 'string' || !req.prompt.trim()) throw new Error('A nonempty prompt is required');
  // The structured 2.5 contract publishes a 10,000-character prompt limit.
  if (spec.promptMax && Array.from(req.prompt).length > spec.promptMax) throw new Error('Video prompt exceeds the selected model limit');
  if (req.n !== undefined && (!['number', 'string'].includes(typeof req.n) || Number(req.n) !== 1)) throw new Error('Only one video per request is supported');
  // Same rule as the envelope: prompt rewriting is not offered here, so an explicit request is refused instead of silently dropped.
  if (req.prompt_extend !== undefined && req.prompt_extend !== null) {
    if (typeof req.prompt_extend !== 'boolean') throw new Error('prompt_extend must be a boolean');
    if (req.prompt_extend === true) throw new Error('提示词智能扩写（prompt_extend）当前渠道暂不支持，请关闭后重试');
  }
  for (const raw of [req.seconds, req.duration]) {
    if (raw !== undefined && (!['number', 'string'].includes(typeof raw) || !String(raw).trim() || !Number.isInteger(Number(raw)) || Number(raw) < spec.min || Number(raw) > spec.max)) throw new Error('Video duration is outside the selected model range');
  }
  if (req.seconds !== undefined && req.duration !== undefined && Number(req.seconds) !== Number(req.duration)) throw new Error('Video duration fields conflict');
  const seconds = Number(req.seconds === undefined ? (req.duration === undefined ? spec.min : req.duration) : req.seconds);
  const resolution = req.resolution === undefined ? '480p' : text(req.resolution).toLowerCase().replace(/^2160p$/, '4k');
  if (!spec.resolutions.includes(resolution)) throw new Error('The selected video resolution is not supported');
  if (req.ratio !== undefined && req.aspect_ratio !== undefined && req.ratio !== req.aspect_ratio) throw new Error('Video aspect ratio fields conflict');
  let ratio = req.aspect_ratio === undefined ? (req.ratio === undefined ? '16:9' : req.ratio) : req.aspect_ratio;
  // Both spellings mean "follow the frame image"; the supplier's frame mode spells it "adaptive".
  if (typeof ratio === 'string' && ['auto', 'adaptive'].includes(ratio.toLowerCase())) ratio = 'Auto';
  // Do not forward opaque passthrough structures which could change billing or drop media.
  for (const key of ['input', 'parameters', 'image', 'input_reference', 'shots', 'generate_audio', 'negative_prompt', 'seed', 'task_mode']) if (req[key] !== undefined) throw new Error('Unsupported video field: ' + key);
  const references = [];
  const hasReferences = req.references !== undefined;
  if (hasReferences) {
    if (!Array.isArray(req.references)) throw new Error('Video references must be an array');
    for (const r of req.references) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('Invalid video reference');
      references.push({ type: r.type, role: r.role === undefined ? 'reference' : r.role, source: r.source });
    }
  }
  for (const [type, primary, alias] of [['image', 'images', 'referenceImages'], ['video', 'videos', 'referenceVideos'], ['audio', 'audios', 'referenceAudios']]) {
    if (req[primary] !== undefined && req[alias] !== undefined) throw new Error('Use one reference field per media type');
    const urls = req[primary] === undefined ? req[alias] : req[primary];
    if (urls === undefined) continue;
    if (hasReferences) throw new Error('Do not mix reference arrays with the unified references field');
    if (!Array.isArray(urls)) throw new Error('Video reference URLs must be an array');
    for (const url of urls) references.push({ type, role: 'reference', source: url });
  }
  for (const [key, role] of [['first_image', 'first_frame'], ['last_image', 'last_frame']]) {
    if (req[key] !== undefined) {
      if (hasReferences) throw new Error('Do not mix frame fields with the unified references field');
      references.push({ type: 'image', role, source: req[key] });
    }
  }
  const counts = { image: 0, audio: 0, video: 0 }, frames = [], seen = new Set();
  for (const r of references) {
    if (!['image', 'video', 'audio'].includes(r.type) || !['reference', 'first_frame', 'last_frame'].includes(r.role)) throw new Error('Invalid video reference type or role');
    if (r.role !== 'reference' && r.type !== 'image') throw new Error('Frame references must be images');
    if (typeof r.source !== 'string' || !/^https:\/\/[^\s/?#:@]+(?::[0-9]{1,5})?\/[^\s]*$/i.test(r.source)) throw new Error('References require public HTTPS file URLs without embedded credentials');
    if (seen.has(r.source)) throw new Error('Reference URLs must be unique');
    seen.add(r.source);counts[r.type]++;
    if (r.role !== 'reference') frames.push(r);
  }
  // Models without supplier-side frame mode take a single start image as an ordinary reference instead, so
  // canvas image-to-video nodes keep working with the reference semantics published in the catalog.
  if (frames.length === 1 && frames[0].role === 'first_frame' && !spec.frames && spec.frameFallback) {
    frames[0].role = 'reference';
    req = { ...req, prompt: '@图' + counts.image + ' ' + req.prompt };
    frames.length = 0;
  }
  if (frames.length) {
    if (!spec.frames) throw new Error('Frame mode is not supported by the selected model; submit a single image as a reference instead');
    if (references.length !== frames.length) throw new Error('Frame mode cannot mix ordinary references');
    // The supplier accepts one first frame, or one first frame plus one last frame.
    const first = frames.filter(r => r.role === 'first_frame').length;
    if (first !== 1 || frames.length - first > 1) throw new Error('Frame references must be a first frame or a first and last pair');
    // Frame mode follows the frame image. The supplier rejects every fixed ratio there and only
    // accepts an omitted or adaptive ratio, so the caller's ratio selection is replaced.
    ratio = 'adaptive';
  } else if (!spec.ratios.includes(ratio)) throw new Error('The selected aspect ratio is not supported');
  if (references.length > spec.limits.total) throw new Error('Total reference count exceeds the selected model limit');
  if (Object.keys(counts).some(type => counts[type] > spec.limits[type])) throw new Error('Too many references for the selected media type');
  // The published A-series contract requires every ordinary reference to be cited.
  if (!frames.length) {
    const cited = { image: new Set(), audio: new Set(), video: new Set() };
    const kind = { '图': 'image', '图片': 'image', '视频': 'video', '音频': 'audio' };
    const pattern = /@(图片|图|视频|音频)([0-9]+)/g;
    let match;
    while ((match = pattern.exec(req.prompt)) !== null) {
      const type = kind[match[1]], index = Number(match[2]);
      if (!/^[1-9][0-9]*$/.test(match[2]) || index > counts[type]) throw new Error('Reference number does not match the submitted media');
      cited[type].add(index);
    }
    if (Object.keys(counts).some(k => cited[k].size !== counts[k])) throw new Error('Every reference must be cited in the prompt');
  }
  return { model: spec.target, prompt: req.prompt, seconds, resolution, aspect_ratio: ratio, ...(references.length ? { references } : {}) };
}

export function buildSubmitRequest(ctx) {
  if (ctx.action === 'remix' || (ctx.files || []).length) throw new Error('Use HTTPS reference URLs for a new video');
  return { url: base(ctx) + '/v1/videos', method: 'POST', headers: { ...auth(ctx), 'Content-Type': 'application/json' }, body: normalize(ctx.requestBody, ctx.upstreamModel || ctx.model) };
}
export function extractUsage(ctx) {
  if (ctx.usagePurpose === 'billing_ratios') return null;
  const b = normalize(ctx.requestBody, ctx.upstreamModel || ctx.model);
  return { seconds: b.seconds, resolution: b.resolution };
}
export function parseSubmitResponse(ctx, response) {
  const b = unwrap(response.body), id = b.id || b.task_id;
  if (typeof id !== 'string' || !id.trim()) throw new Error('Video task ID is missing; check task history before resubmitting');
  return { taskId: id, taskData: b };
}
export function buildQueryRequest(ctx) {
  return { url: base(ctx) + '/v1/videos/' + encodeURIComponent(ctx.taskId), method: 'GET', headers: auth(ctx) };
}
export function parseTaskResult(ctx, body) {
  const b = unwrap(body), id = b.id || b.task_id;
  if (id && id !== ctx.taskId) throw new Error('Video task ID mismatch');
  const statuses = { queued: 'QUEUED', pending: 'QUEUED', in_progress: 'IN_PROGRESS', processing: 'IN_PROGRESS', running: 'IN_PROGRESS', completed: 'SUCCESS', succeeded: 'SUCCESS', failed: 'FAILURE', cancelled: 'FAILURE', canceled: 'FAILURE', expired: 'FAILURE' };
  const result = { status: statuses[text(b.status).toLowerCase()] || 'UNKNOWN' };
  if (result.status === 'FAILURE') result.reason = text((b.error || {}).message || b.error || b.message) || 'Video generation failed';
  return result;
}
export function listArtifacts(task) { return task.status === 'SUCCESS' ? [{ key: 'video', type: 'video', mimeType: 'video/mp4' }] : []; }
export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== 'video') throw new Error('artifact_not_found');
  return { url: base(ctx) + '/v1/videos/' + encodeURIComponent(ctx.upstreamTaskId) + '/content', method: (ctx.clientRequest || {}).method || 'GET', headers: auth(ctx) };
}
export const protocols = { openai_video: {
  decodeRequest(ctx) {
    const b = ctx.body || {};let req;
    if (b.kind === 'json') req = b.value;
    else if (b.kind === 'multipart') {
      if ((b.files || []).length) throw new Error('Use HTTPS reference URLs');
      req = {};
      for (const key of Object.keys(b.fields || {})) {
        const values = b.fields[key];
        if (!Array.isArray(values) || values.length !== 1) throw new Error('Provide each video field once');
        req[key] = ['references', 'images', 'videos', 'audios', 'referenceImages', 'referenceVideos', 'referenceAudios'].includes(key) ? JSON.parse(values[0]) : values[0];
      }
    } else throw new Error('JSON or scalar multipart body required');
    const model = text(ctx.model || (req || {}).model), out = normalize(req, ctx.upstreamModel || model);
    return { kind: 'submit', model, action: (out.references || []).length ? 'image_to_video' : 'text_to_video', requestBody: out };
  },
  render(ctx, task) {
    const statuses = { NOT_START: 'queued', SUBMITTED: 'queued', QUEUED: 'queued', IN_PROGRESS: 'in_progress', SUCCESS: 'completed', FAILURE: 'failed' };
    const out = { id: task.task_id, object: 'video', status: statuses[task.status] || 'unknown' };
    const d = task.data && typeof task.data === 'object' && !Array.isArray(task.data) ? task.data : {};
    for (const key of ['seconds', 'duration']) {
      const v = d[key];
      // Retrieval TaskView may omit model identity; request limits remain model-specific above.
      if ((typeof v === 'number' || typeof v === 'string' && v.trim()) && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 30) out[key] = v;
    }
    if (typeof d.resolution === 'string' && ['480p', '720p', '1080p', '4k'].includes(d.resolution.toLowerCase())) out.resolution = d.resolution;
    // A standard NewAPI client, including canvas's built-in newapi-channel-1, downloads the finished
    // video from this public content address. It is relative to the gateway and never names the supplier.
    if (task.status === 'SUCCESS') out.url = '/v1/videos/' + encodeURIComponent(task.task_id) + '/content';
    if (task.status === 'FAILURE') out.error = { code: 'video_generation_failed', message: '视频生成失败，请检查提示词和参考素材；持续失败请联系管理员并提供任务编号。' };
    return out;
  },
} };
