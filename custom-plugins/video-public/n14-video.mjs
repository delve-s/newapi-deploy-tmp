export const meta = {
  apiVersion: 1, key: "n14-video", name: "N14 视频", icon: "text:N14",
  description: { en: "N14 unified video adapter", zh: "N14 统一视频接口" },
  version: "1.1.6", author: { name: "DelveSoul" },
  models: ["seedance-933", "seedance2.0-933-C", "seedance2.0-933-Q", "seedance2.5-V", "wan3.0-prime-720P", "seedance-N14", "seedance2.0-C-N14", "seedance2.0-Q-N14", "seedance2.5-V-N14", "wan3.0-prime-720P-N14", "seedance2.0-720P-M", "seedance2.0-720P-M-N14", "seedance2.0-fast-M", "seedance2.0-fast-M-N14", "seedance2.5-480P-M", "seedance2.5-480P-M-N14", "seedance2.5-M-S", "seedance2.5-M-S-N14", "seedance2.5-s", "seedance2.5-s-N14", "seedance2.5-M", "seedance2.5-M-N14", "seedance2.5-T", "seedance2.5-T-N14"],
  fetchMode: "per_task", upstreams: ["vendor", "new_api"], baseUrl: "https://xingapi.top",
  usageSchema: {
    videos: { type: "number", unit: "count", unitLabel: { en: "video", zh: "条" }, description: { en: "Video count", zh: "视频条数" } },
    seconds: { type: "number", unit: "second", description: { en: "Video duration", zh: "视频时长" } },
    resolution: { enum: ["480p", "720p", "1080p"], description: { en: "Output resolution", zh: "输出分辨率" } }
  }, protocols: ["openai_video"]
};
const aliases = {"seedance-N14": "seedance-933", "seedance2.0-C-N14": "seedance2.0-933-C", "seedance2.0-Q-N14": "seedance2.0-933-Q", "seedance2.5-V-N14": "seedance2.5-V", "wan3.0-prime-720P-N14": "wan3.0-prime-720P", "seedance2.0-720P-M-N14": "seedance2.0-720P-M", "seedance2.0-fast-M-N14": "seedance2.0-fast-M", "seedance2.5-480P-M-N14": "seedance2.5-M", "seedance2.5-M-S-N14": "seedance2.5-M-S", "seedance2.5-s-N14": "seedance2.5-s", "seedance2.5-M-N14": "seedance2.5-M", "seedance2.5-T-N14": "seedance2.5-T"};
const modelSpecs = {"seedance-933": {"duration": [4, 15], "limits": [9, 0, 3], "promptMaxChars": 15000, "resolutions": ["720p"], "defaultResolution": "720p"}, "seedance2.0-720P-M": {"duration": [4, 15], "limits": [9, 3, 3], "promptMaxChars": 5000, "resolutions": ["720p"], "defaultResolution": "720p"}, "seedance2.0-933-C": {"duration": [4, 15], "limits": [9, 3, 3], "promptMaxChars": 8000, "resolutions": ["720p"], "defaultResolution": "720p"}, "seedance2.0-fast-M": {"duration": [4, 15], "limits": [9, 3, 3], "promptMaxChars": 5000, "resolutions": ["720p"], "defaultResolution": "720p"}, "seedance2.5-480P-M": {"duration": [4, 30], "limits": [30, 10, 10], "promptMaxChars": 8000, "resolutions": ["480p", "720p"], "defaultResolution": "480p"}, "seedance2.5-M-S": {"duration": [4, 30], "limits": [30, 10, 10], "promptMaxChars": 8000, "resolutions": ["480p", "720p"], "defaultResolution": "480p"}, "seedance2.5-V": {"duration": [5, 30], "limits": [30, 10, 10], "promptMaxChars": 15000, "resolutions": ["720p"], "defaultResolution": "720p"}, "seedance2.5-T": {"duration": [5, 30], "limits": [30, 10, 10], "promptMaxChars": 15000, "resolutions": ["720p"], "defaultResolution": "720p"}, "seedance2.5-s": {"duration": [4, 30], "limits": [30, 0, 10], "promptMaxChars": 8000, "resolutions": ["720p"], "defaultResolution": "720p"}, "seedance2.5-M": {"duration": [5, 30], "limits": [30, 10, 10], "promptMaxChars": 15000, "resolutions": ["480p", "720p", "1080p"], "defaultResolution": "480p"}};
function txt(v) { return String(v === undefined || v === null ? "" : v).trim(); }
function unwrap(b) { return b && b.data && typeof b.data === "object" && !Array.isArray(b.data) ? b.data : (b || {}); }
function base(ctx) { return txt(ctx.baseUrl).replace(/\/+$/, "").replace(/\/v1$/, ""); }
function normalize(req, model) {
  model = aliases[model] || model;
  if (!meta.models.includes(model)) throw new Error("unsupported N14 model");
  if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request must be an object");
  if (!txt(req.prompt)) throw new Error("prompt is required");
  if (req.n !== undefined && Number(req.n) !== 1) throw new Error("only one video per request is supported");
  if (req.duration !== undefined && req.seconds !== undefined && Number(req.duration) !== Number(req.seconds)) throw new Error("duration and seconds conflict");
  const raw = req.duration === undefined ? req.seconds : req.duration;
  const duration = Number(raw);
  if (typeof raw === "boolean" || !Number.isInteger(duration) || duration < 1) throw new Error("duration must be an explicit positive integer in seconds");
  const ranges = { "seedance-933": [4, 15], "seedance2.0-933-C": [4, 15], "seedance2.0-933-Q": [5, 15], "seedance2.5-V": [5, 30] };
  if (modelSpecs[model]) ranges[model] = modelSpecs[model].duration;
  if (ranges[model] && (duration < ranges[model][0] || duration > ranges[model][1])) throw new Error("duration is outside the model range");
  if (req.ratio !== undefined && req.aspect_ratio !== undefined && req.ratio !== req.aspect_ratio) throw new Error("ratio and aspect_ratio conflict");
  const spec = modelSpecs[model];
  const resolutions = spec ? spec.resolutions : ["720p"];
  const resolution = req.resolution === undefined ? (spec ? spec.defaultResolution : "720p") : txt(req.resolution).toLowerCase();
  if (!resolutions.includes(resolution)) throw new Error("resolution is outside the model range");
  if (req.content || req.input_reference || req.image) throw new Error("use HTTPS URL arrays in images, videos and audios");
  const out = Object.assign({}, req, { model: model, duration: duration, resolution: resolution });
  if (req.ratio !== undefined || req.aspect_ratio !== undefined) out.ratio = req.ratio === undefined ? req.aspect_ratio : req.ratio;
  delete out.seconds; delete out.aspect_ratio; delete out.n;
  const limits = spec ? spec.limits : (model === "wan3.0-prime-720P" ? [10, 5, 5] : [9, 3, 3]);
  ["images", "videos", "audios"].forEach(function (k, i) {
    if (out[k] === undefined) return;
    if (!Array.isArray(out[k]) || out[k].some(function (u) { return typeof u !== "string" || !/^https:\/\//i.test(u); })) throw new Error(k + " must be an array of HTTPS URLs");
    if (out[k].length > limits[i]) throw new Error("too many " + k + " for model");
  });
  if (req.audio !== undefined && req.generate_audio !== undefined) throw new Error("audio and generate_audio cannot both be sent");
  if (out.generate_audio !== undefined && typeof out.generate_audio !== "boolean") throw new Error("generate_audio must be boolean");
  return out;
}
export function buildSubmitRequest(ctx) {
  if (ctx.action === "remix") throw new Error("remix is not supported");
  if ((ctx.files || []).length) throw new Error("upload reference files to HTTPS storage and use URL arrays");
  return { url: base(ctx) + "/v1/videos/generations", method: "POST", headers: { Authorization: "Bearer " + ctx.apiKey, "Content-Type": "application/json" }, body: normalize(ctx.requestBody, txt(ctx.upstreamModel || ctx.model)) };
}
export function parseSubmitResponse(ctx, resp) {
  const b = unwrap(resp.body), id = b.id || b.task_id || b.request_id;
  if (typeof id !== "string" || !txt(id)) throw new Error("upstream task ID is missing; do not resubmit automatically");
  return { taskId: id, taskData: b };
}
export function extractUsage(ctx) {
  if (ctx.usagePurpose === "billing_ratios") return null;
  const b = normalize(ctx.requestBody, txt(ctx.upstreamModel || ctx.model));
  return { videos: 1, seconds: b.duration, resolution: b.resolution };
}
export function extractUsageOnComplete(task, result, body) {
  if (!result || result.status !== "SUCCESS") return {};
  const b = unwrap(body), raw = b.duration === undefined ? b.seconds : b.duration, n = Number(raw), out = {};
  if (raw !== undefined && typeof raw !== "boolean" && Number.isFinite(n) && n > 0) out.seconds = n;
  return out;
}
export function buildQueryRequest(ctx) {
  return { url: base(ctx) + "/v1/videos/" + encodeURIComponent(ctx.taskId), method: "GET", headers: { Authorization: "Bearer " + ctx.apiKey } };
}
export function parseTaskResult(ctx, body) {
  const b = unwrap(body), s = txt(b.status).toLowerCase();
  const m = { preparing: "QUEUED", queued: "QUEUED", pending: "QUEUED", submitted: "QUEUED", running: "IN_PROGRESS", processing: "IN_PROGRESS", in_progress: "IN_PROGRESS", completed: "SUCCESS", succeeded: "SUCCESS", success: "SUCCESS", done: "SUCCESS", finished: "SUCCESS", failed: "FAILURE", failure: "FAILURE", error: "FAILURE", cancelled: "FAILURE", canceled: "FAILURE", expired: "FAILURE" };
  const out = { status: m[s] || "UNKNOWN" };
  if (!m[s]) out.reason = "unrecognized status: " + s;
  if (out.status === "FAILURE") out.reason = txt((b.error || {}).message || b.error || b.error_message || b.message) || "task ended: " + s;
  return out;
}
export function listArtifacts(task) { return task.status === "SUCCESS" ? [{ key: "video", type: "video" }] : []; }
export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  // The canonical upstream /content endpoint may answer a credentialed request with a
  // cross-origin redirect (for example to a CDN), which the host refuses. When the task
  // already carries a public result URL on another origin, fetch it credentialless so the
  // host can validate it and follow redirects without forwarding the channel key.
  const d = ctx.data && typeof ctx.data === "object" && !Array.isArray(ctx.data) ? ctx.data : {};
  const candidates = [d.content_url, d.content && typeof d.content === "object" && d.content.video_url, d.data && typeof d.data === "object" && d.data.content && d.data.content.video_url];
  const stored = candidates.map(txt).find(function (u) { return /^https?:\/\/[^\s]+$/i.test(u) && origin(u) !== origin(base(ctx)); });
  if (stored) return { url: stored, method: (ctx.clientRequest || {}).method || "GET", credentialless: true };
  // Same-origin or missing result URLs: use the authenticated canonical endpoint, since
  // arbitrary result URLs may also require authentication.
  return { url: base(ctx) + "/v1/videos/" + encodeURIComponent(ctx.upstreamTaskId) + "/content", method: (ctx.clientRequest || {}).method || "GET", headers: { Authorization: "Bearer " + ctx.apiKey } };
}
function origin(u) { const m = /^https?:\/\/([^/?#]+)/i.exec(String(u || "")); return m ? m[1].toLowerCase() : ""; }
export const protocols = { openai_video: {
  decodeRequest: function (ctx) {
    const b = ctx.body || {}; let req;
    if (b.kind === "json") req = b.value;
    else if (b.kind === "multipart") {
      if ((b.files || []).length) throw new Error("upload reference files to HTTPS storage and use URL arrays");
      req = {};
      for (const k of Object.keys(b.fields || {})) {
        const values = b.fields[k];
        if (!Array.isArray(values) || values.length !== 1) throw new Error("field must be provided once: " + k);
        req[k] = ["images", "videos", "audios", "generate_audio"].includes(k) ? JSON.parse(values[0]) : values[0];
      }
    } else throw new Error("JSON or scalar multipart body required");
    const model = txt(ctx.model || (req || {}).model);
    const normalized = normalize(req, txt(ctx.upstreamModel) || model);
    return { kind: "submit", model: model, action: (normalized.images || []).length || (normalized.videos || []).length ? "image_to_video" : "text_to_video", requestBody: normalized };
  },
  render: function (ctx, task) {
    const statuses = { NOT_START: "queued", SUBMITTED: "queued", QUEUED: "queued", IN_PROGRESS: "in_progress", SUCCESS: "completed", FAILURE: "failed" };
    const out = { id: task.task_id, object: "video", status: statuses[task.status] || "unknown" };
    // Raw task data remains internal for polling, metering and artifact retrieval.
    const d = task.data && typeof task.data === "object" && !Array.isArray(task.data) ? task.data : {};
    for (const key of ["seconds", "duration"]) {
      const value = Number(d[key]);
      if (d[key] !== undefined && d[key] !== null && d[key] !== "" && Number.isFinite(value) && value >= 0) out[key] = value;
    }
    for (const key of ["resolution", "size", "ratio"]) {
      const value = d[key];
      if (typeof value === "string" && /^[0-9]{1,5}(?:[pP]|[xX:][0-9]{1,5})$/.test(value)) out[key] = value;
    }
    if (task.status === "SUCCESS") {
      // Clients retrieve video through the authenticated content/artifact APIs.
      // A public-origin URL would lose auth for callers on an internal origin.
      const usage = {};
      const source = d.usage && typeof d.usage === "object" ? d.usage : {};
      for (const key of ["input_tokens", "output_tokens", "prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens"]) {
        if (typeof source[key] === "number" && Number.isFinite(source[key]) && source[key] >= 0) usage[key] = source[key];
      }
      if (Object.keys(usage).length) out.usage = usage;
    }
    if (task.status === "FAILURE") out.error = { code: "video_generation_failed", message: "视频生成失败，请调整提示词或素材后重试；持续失败请联系管理员并提供任务编号。" };
    return out;
  }
} };

// Current upstream resolution selectors; historical adapter models remain available for task polling.
meta.usageProfiles = [{"models": ["seedance-N14", "seedance-933"], "schema": {"videos": {"type": "number", "unit": "count", "unitLabel": {"en": "video", "zh": "条"}, "description": {"en": "Video generation unit price", "zh": "视频生成单价"}}, "seconds": {"type": "number", "unit": "second", "description": {"en": "Video duration", "zh": "视频时长"}}, "resolution": {"enum": ["720p"], "description": {"en": "Output resolution", "zh": "输出分辨率"}}}}, {"models": ["seedance2.0-C-N14", "seedance2.0-933-C"], "schema": {"videos": {"type": "number", "unit": "count", "unitLabel": {"en": "video", "zh": "条"}, "description": {"en": "Video generation unit price", "zh": "视频生成单价"}}, "seconds": {"type": "number", "unit": "second", "description": {"en": "Video duration", "zh": "视频时长"}}, "resolution": {"enum": ["720p"], "description": {"en": "Output resolution", "zh": "输出分辨率"}}}}, {"models": ["seedance2.5-480P-M-N14", "seedance2.5-M", "seedance2.5-M-N14"], "schema": {"videos": {"type": "number", "unit": "count", "unitLabel": {"en": "video", "zh": "条"}, "description": {"en": "Video generation unit price", "zh": "视频生成单价"}}, "seconds": {"type": "number", "unit": "second", "description": {"en": "Video duration", "zh": "视频时长"}}, "resolution": {"enum": ["480p", "720p", "1080p"], "description": {"en": "Output resolution", "zh": "输出分辨率"}}}}, {"models": ["seedance2.5-V-N14", "seedance2.5-V", "seedance2.5-T-N14", "seedance2.5-T"], "schema": {"videos": {"type": "number", "unit": "count", "unitLabel": {"en": "video", "zh": "条"}, "description": {"en": "Video generation unit price", "zh": "视频生成单价"}}, "seconds": {"type": "number", "unit": "second", "description": {"en": "Video duration", "zh": "视频时长"}}, "resolution": {"enum": ["720p"], "description": {"en": "Output resolution", "zh": "输出分辨率"}}}}];
