// vendor-video: one task driver for many video upstreams of the same wire family.
// Everything that differs between upstreams lives in the channel's plugin_config
// (declared below), so a new upstream is a new channel, not a new plugin.
const DEFAULTS = { dialect: "openai_flat", submitPath: "/v1/videos", queryPath: "/v1/tasks/{id}", contentMode: "artifacts_signed_url", artifactsPath: "/v1/tasks/{id}/artifacts", contentPath: "/v1/videos/{id}/content", envelope: "data", submitEnvelope: "inherit", durationField: "seconds", ratioField: "ratio", resolutionCase: "lower", imageRole: "reference_image", taskIdPrefix: "task_", defaultSeconds: 5, defaultResolution: "720p", ratios: "16:9,9:16,1:1,4:3,3:4,21:9", signedUrlUnderBase: true };
const MODEL_DEFAULTS = { durationMin: 4, durationMax: 15, excludedDurations: "", resolutions: "480p,720p", maxImages: 9, maxAudios: 3, maxVideos: 3, maxTotal: 12, minImages: 0, promptMaxChars: 0, audioRequires: "", ratioField: "", billingUnit: "requests" };
const perModelField = (title, type) => ({ type: "object", title, additionalProperties: { type, title } });
const t = (zh, en) => ({ zh, en });
export const meta = {
  apiVersion: 1, key: "vendor-video", name: "视频渠道（通用）", icon: "text:视频",
  description: { en: "Configurable video task driver: one plugin, one config per channel", zh: "通用视频任务驱动：一个插件，每个通道一份配置" },
  version: "0.2.3", author: { name: "DelveSoul" },
  models: ["Seedance2.0-fast-480p-N13", "Seedance2.0-fast-720p-N13", "Seedance2.0-mini-480p-N13", "Seedance2.0-mini-720p-N13", "Seedance2.0-720p-N13", "Seedance2.5-720p-N13", "Seedance2.0-fast-轻享-N13", "Seedance2.5-长时-N13", "Seedance2.5-flash-N13", "Seedance2.5-满参-N13", "Seedance2.0-mini-标准-N13", "Seedance2.0-fast-标准-N13", "Seedance2.0-标准-N13", "Seedance2.5-标准-N13", "Seedance2.5-扩展-N13", "Seedance2.0-mini-图生-N13", "Seedance2.0-fast-图生-N13", "Seedance2.0-图生-N13", "minimax-h3"],
  fetchMode: "per_task", upstreams: ["vendor", "new_api"], protocols: ["openai_video"],
  // Static model facts for the model plaza: which usage unit each public model bills by.
  usageProfiles: [
    { models: ["minimax-h3"], schema: { seconds: { type: "number", unit: "second", description: t("视频生成单价", "Video generation unit price") }, resolution: { enum: ["480p", "720p", "768p", "960p", "1080p"], description: t("输出视频分辨率", "Output video resolution") } } },
    { models: ["Seedance2.5-flash-N13", "Seedance2.5-满参-N13"], schema: { seconds: { type: "number", unit: "second", description: t("视频生成单价", "Video generation unit price") }, resolution: { enum: ["480p", "720p", "1080p"], description: t("输出视频分辨率", "Output video resolution") } } },
    { models: ["Seedance2.0-fast-480p-N13", "Seedance2.0-fast-720p-N13", "Seedance2.0-mini-480p-N13", "Seedance2.0-mini-720p-N13", "Seedance2.0-720p-N13", "Seedance2.5-720p-N13", "Seedance2.0-fast-轻享-N13", "Seedance2.5-长时-N13", "Seedance2.0-mini-标准-N13", "Seedance2.0-fast-标准-N13", "Seedance2.0-标准-N13", "Seedance2.5-标准-N13", "Seedance2.5-扩展-N13", "Seedance2.0-mini-图生-N13", "Seedance2.0-fast-图生-N13", "Seedance2.0-图生-N13"], schema: { requests: { type: "number", unit: "count", unitLabel: t("条", "video"), description: t("视频生成单价", "Video generation unit price") }, resolution: { enum: ["480p", "720p", "1080p"], description: t("输出视频分辨率", "Output video resolution") } } }
  ],
  channelConfig: { type: "object", properties: {
    submitPath: { type: "string", title: t("提交任务路径", "Submit path"), default: DEFAULTS.submitPath },
    queryPath: { type: "string", title: t("查询任务路径（{id} 为任务号）", "Query path ({id} = task id)"), default: DEFAULTS.queryPath },
    contentMode: { type: "string", title: t("取视频方式", "Video retrieval"), enum: ["artifacts_signed_url", "canonical_endpoint", "stored_credentialless"], enumTitles: [t("先查素材列表拿签名地址（不带密钥直拉）", "List artifacts, then fetch the signed URL credentialless"), t("调用上游 content 接口（带密钥）", "Call the upstream content endpoint (credentialed)"), t("直拉任务里存的地址（不带密钥）", "Fetch the stored result URL credentialless")], default: DEFAULTS.contentMode },
    artifactsPath: { type: "string", title: t("素材列表路径（{id} 为任务号）", "Artifacts path ({id} = task id)"), default: DEFAULTS.artifactsPath, visibleWhen: { contentMode: "artifacts_signed_url" } },
    contentPath: { type: "string", title: t("content 接口路径（{id} 为任务号）", "Content path ({id} = task id)"), default: DEFAULTS.contentPath, visibleWhen: { contentMode: "canonical_endpoint" } },
    signedUrlUnderBase: { type: "boolean", title: t("签名地址必须位于本通道地址下", "Signed URL must stay under this channel's base URL"), default: DEFAULTS.signedUrlUnderBase, visibleWhen: { contentMode: "artifacts_signed_url" } },
    durationField: { type: "string", title: t("时长字段名", "Duration field"), enum: ["seconds", "duration"], default: DEFAULTS.durationField },
    ratioField: { type: "string", title: t("画幅字段名（默认，可按模型覆盖）", "Aspect ratio field (default; per-model override below)"), enum: ["ratio", "aspect_ratio"], default: DEFAULTS.ratioField },
    dialect: { type: "string", title: t("协议预设", "Wire dialect"), enum: ["openai_flat", "minimax_h3_v2"], enumTitles: [t("OpenAI 风格：prompt/时长/分辨率/素材数组平铺", "OpenAI style: flat prompt/duration/resolution/reference arrays"), t("MiniMax H3 官方 v2：content 数组 + task 信封", "MiniMax H3 official v2: content array + task envelope")], default: DEFAULTS.dialect },
    envelope: { type: "string", title: t("查询响应的信封", "Query response envelope"), enum: ["data", "task", "none"], enumTitles: [t("data 对象", "data object"), t("task 对象", "task object"), t("无信封", "none")], default: DEFAULTS.envelope },
    submitEnvelope: { type: "string", title: t("提交响应的信封（inherit=同查询）", "Submit response envelope (inherit = same as query)"), enum: ["inherit", "data", "task", "none"], default: DEFAULTS.submitEnvelope },
    resolutionCase: { type: "string", title: t("发给上游的分辨率大小写", "Resolution letter case sent upstream"), enum: ["lower", "upper"], enumTitles: [t("小写 768p", "lowercase 768p"), t("大写 768P", "uppercase 768P")], default: DEFAULTS.resolutionCase },
    imageRole: { type: "string", title: t("参考图角色字段值", "Reference image role value"), default: DEFAULTS.imageRole, visibleWhen: { dialect: "minimax_h3_v2" } },
    taskIdPrefix: { type: "string", title: t("上游任务号前缀（空=不检查）", "Upstream task id prefix (empty = no check)"), default: DEFAULTS.taskIdPrefix },
    defaultSeconds: { type: "integer", title: t("默认时长（秒）", "Default duration (seconds)"), default: DEFAULTS.defaultSeconds, minimum: 1 },
    defaultResolution: { type: "string", title: t("默认分辨率", "Default resolution"), default: DEFAULTS.defaultResolution },
    ratios: { type: "string", title: t("支持的画幅（逗号分隔）", "Supported aspect ratios (comma separated)"), default: DEFAULTS.ratios },
    durationMin: perModelField(t("时长下限（秒，按模型）", "Min duration (seconds, per model)"), "integer"),
    durationMax: perModelField(t("时长上限（秒，按模型）", "Max duration (seconds, per model)"), "integer"),
    excludedDurations: perModelField(t("不支持的时长（逗号分隔，按模型）", "Excluded durations (comma separated, per model)"), "string"),
    resolutions: perModelField(t("支持的分辨率（逗号分隔，按模型）", "Supported resolutions (comma separated, per model)"), "string"),
    maxImages: perModelField(t("参考图上限（按模型）", "Max reference images (per model)"), "integer"),
    maxAudios: perModelField(t("参考音频上限（按模型）", "Max reference audios (per model)"), "integer"),
    maxVideos: perModelField(t("参考视频上限（按模型）", "Max reference videos (per model)"), "integer"),
    maxTotal: perModelField(t("参考素材总数上限（按模型）", "Max total references (per model)"), "integer"),
    minImages: perModelField(t("最少参考图数（按模型）", "Min reference images (per model)"), "integer"),
    promptMaxChars: perModelField(t("提示词字数上限（0=不限，按模型）", "Max prompt characters (0 = unlimited, per model)"), "integer"),
    audioRequires: perModelField(t("音频需搭配的素材：空=无要求，image=图，visual=图或视频（按模型）", "Audio requires: empty, image, or visual (per model)"), "string"),
    billingUnit: perModelField(t("计费单位：requests=按条，seconds=按秒（按模型）", "Billing unit: requests or seconds (per model)"), "string"),
    modelRatioField: perModelField(t("画幅字段覆盖：ratio 或 aspect_ratio（按模型，空=用默认）", "Aspect ratio field override (per model; empty = default)"), "string")
  } },
  keyHint: t("上游 API Key", "Upstream API key")
};
function text(v) { return String(v === undefined || v === null ? "" : v).trim(); }
function base(ctx) { return text(ctx.baseUrl).replace(/\/+$/, "").replace(/\/v1$/, ""); }
function auth(ctx) { return { Authorization: "Bearer " + ctx.apiKey, "User-Agent": "Mozilla/5.0" }; }
function envelopeFor(c, submit) { return submit && c.submitEnvelope && c.submitEnvelope !== "inherit" ? c.submitEnvelope : c.envelope; }
function unwrap(body, mode) {
  body = body && typeof body === "object" ? body : {};
  if (mode === "task" && body.task && typeof body.task === "object" && !Array.isArray(body.task)) return body.task;
  if (mode === "none") return body;
  return body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : body;
}
function findStoredUrl(d) {
  const cands = [];
  const push = function (v) { if (typeof v === "string") cands.push(v); };
  const obj = function (v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; };
  const first = function (v) { return Array.isArray(v) && v[0] && typeof v[0] === "object" ? v[0] : {}; };
  push(d.content_url); push(d.video_url); push(d.url); push(d.download_url);
  const c = obj(d.content); push(c.video_url); push(c.url); push(c.download_url);
  for (const key of ["results", "outputs"]) { const e = first(d[key]); push(e.url); push(e.download_url); push(e.video_url); }
  for (const key of ["task", "data"]) { const inner = obj(d[key]); push(inner.content_url); push(inner.video_url); push(inner.url); const ic = obj(inner.content); push(ic.url); push(ic.video_url); }
  const sc = obj(d.sparkcine); const so = first(sc.outputs); push(so.download_url); push(so.url);
  return cands.map(text).find(function (u) { return /^https:\/\/[^\s]+$/i.test(u); }) || "";
}
function cfg(ctx) { return Object.assign({}, DEFAULTS, ctx.config && typeof ctx.config === "object" ? ctx.config : {}); }
function list(v) { return text(v).split(",").map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean); }
function intMap(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
function strMap(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
function specFor(ctx, requestModel) {
  const c = cfg(ctx), names = [ctx.model, ctx.upstreamModel, requestModel].filter(Boolean);
  const pick = function (m, fallback) { for (const n of names) { const v = m[n]; if (v !== undefined && v !== null && v !== "") return v; } return fallback; };
  const pickInt = function (m, fallback) { const v = pick(m, fallback); const n = Number(v); return Number.isFinite(n) ? n : fallback; };
  const s = {
    durationMin: pickInt(intMap(c.durationMin), MODEL_DEFAULTS.durationMin), durationMax: pickInt(intMap(c.durationMax), MODEL_DEFAULTS.durationMax),
    excluded: list(pick(strMap(c.excludedDurations), MODEL_DEFAULTS.excludedDurations)).map(Number),
    resolutions: list(pick(strMap(c.resolutions), MODEL_DEFAULTS.resolutions)),
    maxImages: pickInt(intMap(c.maxImages), MODEL_DEFAULTS.maxImages), maxAudios: pickInt(intMap(c.maxAudios), MODEL_DEFAULTS.maxAudios), maxVideos: pickInt(intMap(c.maxVideos), MODEL_DEFAULTS.maxVideos), maxTotal: pickInt(intMap(c.maxTotal), MODEL_DEFAULTS.maxTotal),
    minImages: pickInt(intMap(c.minImages), MODEL_DEFAULTS.minImages), promptMax: pickInt(intMap(c.promptMaxChars), MODEL_DEFAULTS.promptMaxChars),
    audioRequires: text(pick(strMap(c.audioRequires), MODEL_DEFAULTS.audioRequires)), ratioField: text(pick(strMap(c.modelRatioField), "")) || c.ratioField,
    billingUnit: text(pick(strMap(c.billingUnit), MODEL_DEFAULTS.billingUnit))
  };
  return { config: c, spec: s, ratios: list(c.ratios) };
}
function normalize(ctx, req) {
  // The route decode runs before a channel exists: only the request body
  // names the model there, so it is the last fallback for spec lookups.
  const requestModel = text((req || {}).model);
  const { config: c, spec, ratios } = specFor(ctx, requestModel);
  const model = text(ctx.upstreamModel) || text(ctx.model) || requestModel;
  if (!model) throw new Error("model is required");
  if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request must be an object");
  if (typeof req.prompt !== "string" || !req.prompt.trim() || (spec.promptMax > 0 && req.prompt.length > spec.promptMax)) throw new Error("prompt must be nonempty and within the selected model character limit");
  if (req.n !== undefined && (typeof req.n === "boolean" || !["string", "number"].includes(typeof req.n) || Number(req.n) !== 1)) throw new Error("one video per request required");
  if (req.seconds !== undefined && req.duration !== undefined && Number(req.seconds) !== Number(req.duration)) throw new Error("seconds and duration conflict");
  const raw = req.seconds === undefined ? (req.duration === undefined ? c.defaultSeconds : req.duration) : req.seconds;
  const seconds = Number(raw);
  // The route decode runs before a channel is chosen, so it has no channel
  // config: there only the shape is checked; the per-model limits apply at
  // submit time, when the executing channel is known.
  const strict = ctx.config && typeof ctx.config === "object" && Object.keys(ctx.config).length > 0;
  if (!["string", "number"].includes(typeof raw) || !Number.isInteger(seconds) || seconds < 1) throw new Error("duration must be an explicit positive integer in seconds");
  if (strict && (seconds < spec.durationMin || seconds > spec.durationMax || spec.excluded.includes(seconds))) throw new Error("duration is not supported by the selected model");
  const requested = req.resolution === undefined ? c.defaultResolution : text(req.resolution).toLowerCase();
  const resolution = requested === "2160p" ? "4k" : requested;
  if (strict && !spec.resolutions.includes(resolution)) throw new Error("resolution is not supported by the selected model");
  const upstreamResolution = c.resolutionCase === "upper" ? resolution.toUpperCase() : resolution;
  if (req.ratio !== undefined && req.aspect_ratio !== undefined && req.ratio !== req.aspect_ratio) throw new Error("ratio and aspect_ratio conflict");
  const ratio = req.ratio === undefined ? (req.aspect_ratio === undefined ? "16:9" : req.aspect_ratio) : req.ratio;
  if (strict && !ratios.includes(ratio)) throw new Error("unsupported ratio");
  if (req.content || req.image || req.input_reference) throw new Error("use HTTPS URL arrays: images, videos, audios");
  const refs = {};
  let total = 0; const seen = new Set();
  const limits = { images: spec.maxImages, audios: spec.maxAudios, videos: spec.maxVideos };
  for (const key of ["images", "audios", "videos"]) {
    const value = req[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length > limits[key]) throw new Error("too many or invalid " + key);
    for (const url of value) {
      if (typeof url !== "string" || !/^https:\/\/[^\s/?#:@]+(?::[0-9]{1,5})?\/[^\s]*$/.test(url)) throw new Error("invalid " + key + " HTTPS URL array");
      if (seen.has(url)) throw new Error("reference URLs must be unique");
      seen.add(url);
    }
    total += value.length;
    if (value.length) refs[key] = value.slice();
  }
  if (total > spec.maxTotal) throw new Error("total reference count exceeds the selected model limit");
  if ((refs.images || []).length < spec.minImages) throw new Error("at least one reference image is required");
  if ((refs.audios || []).length && spec.audioRequires) {
    const hasImage = (refs.images || []).length > 0, hasVideo = (refs.videos || []).length > 0;
    if (!hasImage && (spec.audioRequires === "image" || !hasVideo)) throw new Error("audio references require " + (spec.audioRequires === "image" ? "a reference image" : "a reference image or video"));
  }
  let body;
  if (c.dialect === "minimax_h3_v2") {
    const content = [{ type: "text", text: req.prompt }];
    for (const url of refs.images || []) content.push({ type: "image_url", image_url: { url }, role: c.imageRole });
    for (const url of refs.videos || []) content.push({ type: "video_url", video_url: { url }, role: "reference_video" });
    for (const url of refs.audios || []) content.push({ type: "audio_url", audio_url: { url } });
    body = { model, content, resolution: upstreamResolution };
    body[c.durationField] = seconds;
    body[spec.ratioField] = ratio;
  } else {
    body = { model, prompt: req.prompt };
    body[c.durationField] = seconds;
    body.resolution = upstreamResolution;
    body[spec.ratioField] = ratio;
    for (const key of ["images", "audios", "videos"]) if (refs[key]) body[key] = refs[key];
  }
  return { body, seconds, resolution, billingUnit: spec.billingUnit, config: c };
}
const STATUS = { queued: ["not_start", "not_started", "submitted", "queued", "queueing", "pending", "preparing", "prepared", "created", "waiting"], running: ["in_progress", "running", "processing", "generating"], success: ["success", "succeeded", "completed", "complete", "done", "finished"], failure: ["failure", "failed", "fail", "error", "cancelled", "canceled", "cancel", "expired", "timeout", "timed_out"] };
function statusOf(raw) {
  const s = text(raw).toLowerCase();
  for (const k of Object.keys(STATUS)) if (STATUS[k].includes(s)) return k === "running" ? "IN_PROGRESS" : k === "queued" ? "QUEUED" : k === "success" ? "SUCCESS" : "FAILURE";
  return "UNKNOWN";
}
function pathWith(template, id) { return template.replace(/\{id\}/g, encodeURIComponent(id)); }
export function buildSubmitRequest(ctx) {
  if (ctx.action === "remix" || (ctx.files || []).length) throw new Error("use HTTPS reference URLs for a new video");
  const { body, config: c } = normalize(ctx, ctx.requestBody);
  return { url: base(ctx) + c.submitPath, method: "POST", headers: Object.assign(auth(ctx), { "Content-Type": "application/json" }), body };
}
export function parseSubmitResponse(ctx, resp) {
  const c = cfg(ctx), status = Number((resp || {}).status || 0);
  // An upstream rejection reaches the client as one of three neutral messages;
  // the upstream body (its request id, field paths, internal details) never does.
  if (status && (status < 200 || status >= 300)) throw new Error(status === 429 ? "generation service is busy, please retry later" : status >= 500 ? "generation service is temporarily unavailable, please retry later" : "generation request was rejected, please check the duration, resolution, aspect ratio and references");
  const b = unwrap(resp.body, envelopeFor(c, true));
  const id = b.id || b.task_id || b.request_id;
  const prefix = c.taskIdPrefix;
  if (typeof id !== "string" || !text(id) || (prefix && !id.startsWith(prefix))) throw new Error("upstream task ID missing; check task history before resubmitting");
  return { taskId: id, taskData: b };
}
export function extractUsage(ctx) {
  if (ctx.usagePurpose === "billing_ratios") return null;
  const n = normalize(ctx, ctx.requestBody);
  return n.billingUnit === "seconds" ? { seconds: n.seconds, resolution: n.resolution } : { requests: 1, resolution: n.resolution };
}
export function buildQueryRequest(ctx) { return { url: base(ctx) + pathWith(cfg(ctx).queryPath, ctx.taskId), method: "GET", headers: auth(ctx) }; }
export function parseTaskResult(ctx, body) {
  const b = unwrap(body, envelopeFor(cfg(ctx), false));
  if (b.task_id && b.task_id !== ctx.taskId) throw new Error("upstream task ID mismatch");
  const out = { status: statusOf(b.status) };
  if (b.progress) out.progress = text(b.progress);
  if (out.status === "FAILURE") out.reason = text(b.fail_reason || (b.error || {}).message || b.message) || "video generation failed";
  return out;
}
export function listArtifacts(task) { return task.status === "SUCCESS" ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : []; }
export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const c = cfg(ctx), method = (ctx.clientRequest || {}).method || "GET";
  if (c.contentMode === "canonical_endpoint") return { url: base(ctx) + pathWith(c.contentPath, ctx.upstreamTaskId), method, headers: auth(ctx) };
  if (c.contentMode === "stored_credentialless") {
    const stored = findStoredUrl(ctx.data);
    if (stored) return { url: stored, method, credentialless: true };
    return { url: base(ctx) + pathWith(c.contentPath, ctx.upstreamTaskId), method, headers: auth(ctx) };
  }
  const response = utils.fetch({ url: base(ctx) + pathWith(c.artifactsPath, ctx.upstreamTaskId), method: "GET", headers: auth(ctx) });
  if (response.status !== 200) throw new Error("upstream artifact list unavailable");
  const b = unwrap(response.body, envelopeFor(c, false));
  if (b.task_id && b.task_id !== ctx.upstreamTaskId) throw new Error("artifact task ID mismatch");
  const video = (b.artifacts || []).find(function (a) { return a.type === "video"; });
  let url = text(video && video.content_url || b.legacy_content_url);
  if (url.startsWith("/")) url = base(ctx) + url;
  if (!/^https:\/\//i.test(url) || (c.signedUrlUnderBase && !url.startsWith(base(ctx) + "/v1/"))) throw new Error("upstream signed video URL missing or invalid");
  return { url, method, credentialless: true };
}
export const protocols = { openai_video: {
  decodeRequest(ctx) {
    const b = ctx.body || {}; let req;
    if (b.kind === "json") req = b.value;
    else if (b.kind === "multipart") {
      if ((b.files || []).length) throw new Error("use HTTPS reference URLs");
      req = {};
      for (const k of Object.keys(b.fields || {})) {
        const values = b.fields[k];
        if (!Array.isArray(values) || values.length !== 1) throw new Error("provide field once: " + k);
        req[k] = ["images", "videos", "audios"].includes(k) ? JSON.parse(values[0]) : values[0];
      }
    } else throw new Error("JSON or scalar multipart body required");
    const model = text(ctx.model || (req || {}).model), n = normalize(ctx, req);
    const refs = n.body.content ? n.body.content.filter(function (p) { return p.type === "image_url" || p.type === "video_url"; }).length : ((n.body.images || []).length + (n.body.videos || []).length);
    return { kind: "submit", model, action: refs ? "image_to_video" : "text_to_video", requestBody: n.body };
  },
  render(ctx, task) {
    const statuses = { NOT_START: "queued", SUBMITTED: "queued", QUEUED: "queued", IN_PROGRESS: "in_progress", SUCCESS: "completed", FAILURE: "failed" };
    const out = { id: task.task_id, object: "video", status: statuses[task.status] || "unknown" };
    // Raw task data remains internal for polling, metering and artifact retrieval.
    const d = task.data && typeof task.data === "object" && !Array.isArray(task.data) ? task.data : {};
    for (const key of ["seconds", "duration"]) {
      const value = d[key];
      const scalar = typeof value === "number" || typeof value === "string" && value.trim() !== "";
      if (scalar && Number.isFinite(Number(value)) && Number(value) >= 0) out[key] = value;
    }
    for (const key of ["resolution", "size", "ratio"]) {
      const value = d[key];
      if (typeof value === "string" && (/^[0-9]{1,5}(?:[pP]|[xX:][0-9]{1,5})$/.test(value) || key === "resolution" && value === "4k")) out[key] = value;
    }
    if (task.status === "SUCCESS") {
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