// Scenepond asynchronous task API (POST /v1/tasks) adapter for the per-request 720p Seedance 2.0 Fast line.
// One public identity maps to three supplier operations: text-to-video, image-to-video (frames only) and
// reference-to-video (any other reference media). Only the per-request 720p tier is exposed here.
const spec = {
  public: 'Seedance2.0-fast-按条-N19', family: 'scenepond-cs/seedance-2.0-fast', min: 4, max: 15, promptMax: 3000,
  ratios: ['adaptive', '21:9', '16:9', '9:16', '4:3', '1:1', '3:4'], resolutions: ['720p'],
  limits: { image: 9, video: 3, audio: 3, total: 12 },
};
const requestSchema = { requests: { type: 'number', unit: 'count', unitLabel: { en: 'request', zh: '次' }, description: { en: 'Billed requests', zh: '计费请求数' } }, resolution: { enum: ['720p'], description: { en: 'Output video resolution', zh: '输出视频分辨率' } } };
export const meta = {
  apiVersion: 1, key: 'n19-video', name: 'N19 视频', icon: 'text:N19',
  description: { en: 'N19 video task adapter', zh: 'N19 视频任务接口' },
  version: '1.0.1', author: { name: 'DelveSoul' }, models: [spec.public], protocols: ['openai_video'], fetchMode: 'per_task',
  usageSchema: requestSchema, usageProfiles: [{ models: [spec.public], schema: requestSchema }],
};

function text(value) { return typeof value === 'string' ? value.trim() : ''; }
function base(ctx) { return text(ctx.baseUrl).replace(/\/+$/, '').replace(/\/v1$/, ''); }
function auth(ctx) { return { Authorization: 'Bearer ' + ctx.apiKey, 'User-Agent': 'Mozilla/5.0' }; }
function unwrap(body) { return body && body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : body || {}; }
const mediaKind = { image_url: 'image', video_url: 'video', audio_url: 'audio' };
const kindAlias = { reference_image: 'reference', reference_video: 'reference', reference_audio: 'reference' };
const assetType = { image: 'image', video: 'video', audio: 'audio' };

function normalize(req, model) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('The request must be a JSON object');
  if (model !== spec.public && model !== spec.family && !model.startsWith(spec.family + '/')) throw new Error('The selected video model is not supported');
  if (req.content !== undefined) {
    if (!Array.isArray(req.content)) throw new Error('Video content must be an array');
    const refs = [], prompts = [];
    for (const item of req.content) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid video content item');
      if (item.type === 'text') {
        if (typeof item.text !== 'string') throw new Error('Invalid video prompt');
        prompts.push(item.text); continue;
      }
      const type = mediaKind[item.type];
      if (!type) throw new Error('Unsupported video content type');
      const role = item.role === undefined || item.role === 'reference_' + type ? 'reference' : item.role;
      refs.push({ type, role, source: (item[item.type] || {}).url });
    }
    if (prompts.length !== 1 || (req.prompt !== undefined && req.prompt !== prompts[0])) throw new Error('Video prompt fields conflict');
    if (['references', 'images', 'videos', 'audios', 'referenceImages', 'referenceVideos', 'referenceAudios', 'first_image', 'last_image'].some(k => req[k] !== undefined)) throw new Error('Do not mix video content with other reference fields');
    req = { ...req, prompt: prompts[0], references: refs };
    delete req.content;
  }
  if (typeof req.prompt !== 'string' || !req.prompt.trim()) throw new Error('A nonempty prompt is required');
  if (Array.from(req.prompt).length > spec.promptMax) throw new Error('Video prompt exceeds the selected model limit (' + spec.promptMax + ' characters)');
  if (req.n !== undefined && (!['number', 'string'].includes(typeof req.n) || Number(req.n) !== 1)) throw new Error('Only one video per request is supported');
  for (const raw of [req.seconds, req.duration]) {
    if (raw !== undefined && (!['number', 'string'].includes(typeof raw) || !String(raw).trim() || !Number.isInteger(Number(raw)) || Number(raw) < spec.min || Number(raw) > spec.max)) throw new Error('Video duration is outside the selected model range');
  }
  if (req.seconds !== undefined && req.duration !== undefined && Number(req.seconds) !== Number(req.duration)) throw new Error('Video duration fields conflict');
  const seconds = Number(req.seconds === undefined ? (req.duration === undefined ? 5 : req.duration) : req.seconds);
  const resolution = req.resolution === undefined ? '720p' : text(req.resolution).toLowerCase();
  if (!spec.resolutions.includes(resolution)) throw new Error('This per-request model only supports 720p');
  if (req.ratio !== undefined && req.aspect_ratio !== undefined && req.ratio !== req.aspect_ratio) throw new Error('Video aspect ratio fields conflict');
  let ratio = req.aspect_ratio === undefined ? (req.ratio === undefined ? '16:9' : req.ratio) : req.aspect_ratio;
  if (typeof ratio === 'string' && ['auto', 'adaptive'].includes(ratio.toLowerCase())) ratio = 'adaptive';
  if (typeof ratio !== 'string' || !spec.ratios.includes(ratio)) throw new Error('The selected aspect ratio is not supported');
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
    const role = kindAlias[r.role] || r.role;
    if (!['image', 'video', 'audio'].includes(r.type) || !['reference', 'first_frame', 'last_frame'].includes(role)) throw new Error('Invalid video reference type or role');
    if (role !== 'reference' && r.type !== 'image') throw new Error('Frame references must be images');
    if (typeof r.source !== 'string' || !/^https:\/\/[^\s/?#:@]+(?::[0-9]{1,5})?\/[^\s]*$/i.test(r.source)) throw new Error('References require public HTTPS file URLs without embedded credentials');
    if (seen.has(r.source)) throw new Error('Reference URLs must be unique');
    seen.add(r.source); counts[r.type]++; r.role = role;
    if (role !== 'reference') frames.push(r);
  }
  if (frames.length) {
    const first = frames.filter(r => r.role === 'first_frame').length;
    if (first !== 1 || frames.length - first > 1) throw new Error('Frame references must be a first frame or a first and last pair');
  }
  // The supplier needs at least one image or video next to reference audio.
  if (references.length && !references.some(r => r.type !== 'audio')) throw new Error('Reference audio requires at least one image or video');
  if (references.length > spec.limits.total) throw new Error('Total reference count exceeds the selected model limit');
  if (Object.keys(counts).some(type => counts[type] > spec.limits[type])) throw new Error('Too many references for the selected media type');
  // The normalized value stays in the public input shape so the gateway can persist it and feed it back
  // into usage extraction and submission; the supplier body is derived from it separately.
  return { prompt: req.prompt, seconds, resolution, aspect_ratio: ratio, ...(references.length ? { references } : {}) };
}
// Supplier operation: frames alone use image-to-video; any other media uses reference-to-video; nothing uses text-to-video.
function supplierBody(norm) {
  const references = norm.references || [];
  const hasOther = references.some(r => r.role === 'reference');
  const operation = !references.length ? 'text-to-video' : hasOther ? 'reference-to-video' : 'image-to-video';
  const parameters = { prompt: norm.prompt, aspect_ratio: norm.aspect_ratio, duration: norm.seconds, resolution: norm.resolution };
  if (references.length) {
    parameters.reference_assets = references.map(r => ({ url: r.source, role: r.role, ...(operation === 'reference-to-video' ? { media_type: assetType[r.type] } : {}) }));
  }
  return { model: spec.family + '/' + operation, parameters };
}

export function buildSubmitRequest(ctx) {
  if (ctx.action === 'remix' || (ctx.files || []).length) throw new Error('Use HTTPS reference URLs for a new video');
  const body = supplierBody(normalize(ctx.requestBody, ctx.upstreamModel || ctx.model));
  return { url: base(ctx) + '/v1/tasks', method: 'POST', headers: { ...auth(ctx), 'Content-Type': 'application/json' }, body };
}
export function extractUsage(ctx) {
  if (ctx.usagePurpose === 'billing_ratios') return null;
  const b = normalize(ctx.requestBody, ctx.upstreamModel || ctx.model);
  return { requests: 1, resolution: b.resolution };
}
export function parseSubmitResponse(ctx, response) {
  const b = unwrap(response.body), id = b.task_id || b.id;
  if (typeof id !== 'string' || !id.trim()) throw new Error('Video task ID is missing; check task history before resubmitting');
  return { taskId: id, taskData: b };
}
export function buildQueryRequest(ctx) {
  return { url: base(ctx) + '/v1/tasks/' + encodeURIComponent(ctx.taskId), method: 'GET', headers: auth(ctx) };
}
export function parseTaskResult(ctx, body) {
  const b = unwrap(body), id = b.task_id || b.id;
  if (id && id !== ctx.taskId) throw new Error('Video task ID mismatch');
  const statuses = { queued: 'QUEUED', pending: 'QUEUED', processing: 'IN_PROGRESS', in_progress: 'IN_PROGRESS', running: 'IN_PROGRESS', succeeded: 'SUCCESS', completed: 'SUCCESS', success: 'SUCCESS', failed: 'FAILURE', cancelled: 'FAILURE', canceled: 'FAILURE', expired: 'FAILURE' };
  const result = { status: statuses[text(b.status).toLowerCase()] || 'UNKNOWN' };
  if (result.status === 'FAILURE') result.reason = text((b.error || {}).message || b.error || b.message) || 'Video generation failed';
  return result;
}
export function listArtifacts(task) { return task.status === 'SUCCESS' ? [{ key: 'video', type: 'video', mimeType: 'video/mp4' }] : []; }
export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== 'video') throw new Error('artifact_not_found');
  return { url: base(ctx) + '/v1/tasks/' + encodeURIComponent(ctx.upstreamTaskId) + '/artifacts/video/content', method: (ctx.clientRequest || {}).method || 'GET', headers: { ...auth(ctx), Accept: 'video/mp4' } };
}
export const protocols = { openai_video: {
  decodeRequest(ctx) {
    const b = ctx.body || {}; let req;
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
    const references = out.references || [];
    return { kind: 'submit', model, action: references.length ? (references.every(r => r.role !== 'reference') ? 'image_to_video' : 'reference_to_video') : 'text_to_video', requestBody: { model, ...out } };
  },
  render(ctx, task) {
    const statuses = { NOT_START: 'queued', SUBMITTED: 'queued', QUEUED: 'queued', IN_PROGRESS: 'in_progress', SUCCESS: 'completed', FAILURE: 'failed' };
    const out = { id: task.task_id, object: 'video', model: (task.properties || {}).origin_model_name || ctx.model, status: statuses[task.status] || 'unknown' };
    const d = task.data && typeof task.data === 'object' && !Array.isArray(task.data) ? task.data : {};
    for (const key of ['seconds', 'duration']) {
      const v = d[key];
      if ((typeof v === 'number' || typeof v === 'string' && v.trim()) && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 30) out[key] = v;
    }
    if (typeof d.resolution === 'string' && spec.resolutions.includes(d.resolution.toLowerCase())) out.resolution = d.resolution;
    if (task.status === 'FAILURE') out.error = { code: 'video_generation_failed', message: '视频生成失败，请检查提示词和参考素材；持续失败请联系管理员并提供任务编号。' };
    return out;
  },
} };