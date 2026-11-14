export const meta = {
  apiVersion: 1,
  key: "n03-video",
  name: "N03 视频",
  icon: "text:N03",
  description: { en: "N03 Seedance and MiniMax H3 video API", zh: "N03 Seedance 与 MiniMax H3 视频接口" },
  version: "1.0.3",
  author: { name: "DelveSoul" },
  models: ["seedance2.5-yx-ml", "seedance2.5-yx-count", "minimax-h3-fast", "minimax-h3-quality", "minimax-h3-15s"],
  fetchMode: "per_task",
  upstreams: ["vendor", "new_api"],
  baseUrl: "https://yuxibox.xyz",
  usageSchema: {
    seconds: { type: "number", unit: "second", description: { en: "Video duration", zh: "视频时长" } },
    video_count: { type: "number", unit: "count", unitLabel: { en: "video", zh: "条" }, description: { en: "Video count", zh: "视频条数" } },
    billing_period: { enum: ["peak", "off_peak"], description: { en: "Submission time period", zh: "提交时段" }, enumLabels: { peak: { en: "Peak", zh: "高峰" }, off_peak: { en: "Off-peak", zh: "空闲" } } },
    resolution: { enum: ["480p", "768p", "720p", "1080p"], description: { en: "Output resolution", zh: "输出分辨率" } }
  },
  protocols: ["openai_video"]
};

function text(v) { return String(v === undefined || v === null ? "" : v).trim(); }
function isSeedance(model) { return model === "seedance2.5-yx-ml" || model === "seedance2.5-yx-count"; }
function isH3(model) { return model === "minimax-h3-fast" || model === "minimax-h3-quality" || model === "minimax-h3-15s"; }
function modelOf(ctx) { return text(ctx && (ctx.upstreamModel || ctx.model)); }

function normalize(req, model) {
  req = req || {};
  if (!meta.models.includes(model)) throw new Error("unsupported N03 video model");
  if (!text(req.prompt)) throw new Error("field prompt is required");
  const out = Object.assign({}, req);
  let raw = req.seconds !== undefined ? req.seconds : req.duration;
  if (raw === undefined) raw = isSeedance(model) ? (model === "seedance2.5-yx-count" ? 30 : 5) : 5;
  const seconds = Number(raw);
  const min = 1, max = isSeedance(model) ? 30 : 15;
  if (typeof raw === "boolean" || !Number.isInteger(seconds) || seconds < min || seconds > max) throw new Error("duration must be an integer between " + min + " and " + max);
  if (isSeedance(model) && model === "seedance2.5-yx-ml" && seconds < 5) throw new Error("seedance2.5-yx-ml duration must be between 5 and 30");
  if (req.n !== undefined && Number(req.n) !== 1) throw new Error("only one video per request is supported");
  out.duration = seconds;
  delete out.seconds;
  if (isH3(model)) {
    const r = text(req.resolution || "480p").toLowerCase();
    if (!["480p", "768p", "1080p"].includes(r)) throw new Error("unsupported MiniMax H3 resolution");
    if (r === "1080p" && seconds > 10) throw new Error("1080p MiniMax H3 duration cannot exceed 10 seconds");
    out.resolution = r === "720p" ? "768p" : r;
  } else {
    out.resolution = "720p";
  }
  return out;
}

export function buildSubmitRequest(ctx) {
  const model = modelOf(ctx);
  const req = normalize(ctx.requestBody, model);
  const headers = { Authorization: "Bearer " + ctx.apiKey, "Content-Type": "application/json" };
  req.model = model;
  return { url: ctx.baseUrl + "/v1/videos", method: "POST", headers: headers, body: req };
}

export function parseSubmitResponse(ctx, resp) {
  const body = resp.body || {};
  const id = body.id || body.task_id;
  if (!id) throw new Error("task_id is empty");
  return { taskId: id, taskData: body };
}

export function extractUsage(ctx) {
  if (ctx.usagePurpose === "billing_ratios") return null;
  const model = modelOf(ctx), req = normalize(ctx.requestBody, model);
  const facts = { resolution: String(req.resolution).toLowerCase() };
  if (isSeedance(model)) facts.video_count = 1;
  else {
    facts.seconds = req.duration;
    facts.billing_period = (new Date()).getUTCHours() + 8 >= 8 && (new Date()).getUTCHours() + 8 < 24 ? "peak" : "off_peak";
  }
  return facts;
}

export function extractUsageOnComplete(task, result, body) {
  if (!result || result.status !== "SUCCESS") return {};
  const model = modelOf(task), b = body || {}, facts = {};
  if (isSeedance(model)) facts.video_count = 1;
  else {
    const n = Number(b.duration || b.seconds);
    if (Number.isInteger(n) && n >= 1 && n <= 15) facts.seconds = n;
    facts.billing_period = text(b.billing_period);
    if (!["peak", "off_peak"].includes(facts.billing_period)) delete facts.billing_period;
  }
  const r = text(b.resolution).toLowerCase();
  if (["480p","768p","720p","1080p"].includes(r)) facts.resolution = r === "720p" ? "768p" : r;
  return facts;
}

export function buildQueryRequest(ctx) {
  return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.taskId), method: "GET", headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export function parseTaskResult(ctx, body) {
  body = body || {};
  const statuses = { queued: "QUEUED", pending: "QUEUED", running: "IN_PROGRESS", processing: "IN_PROGRESS", in_progress: "IN_PROGRESS", succeeded: "SUCCESS", completed: "SUCCESS", failed: "FAILURE", failure: "FAILURE", canceled: "FAILURE", cancelled: "FAILURE" };
  const status = statuses[String(body.status || "").toLowerCase()];
  const result = { status: status || "UNKNOWN" };
  if (!status) result.reason = "unrecognized status: " + String(body.status || "");
  if (result.status === "FAILURE") result.reason = text(body.error) || "task failed";
  if (body.progress !== undefined) result.progress = String(body.progress).replace("%", "") + "%";
  return result;
}

export function listArtifacts(task) {
  return task.status === "SUCCESS" ? [{ key: "video", type: "video" }] : [];
}

export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const d = ctx.data || {};
  const entries = Array.isArray(d.results) ? d.results : [];
  const url = text(d.video_url || d.url || (entries[0] || {}).url || (d.content || {}).video_url);
  if (/^https:\/\//i.test(url)) return { url: url, method: ctx.clientRequest.method, credentialless: true };
  return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.upstreamTaskId) + "/content", method: ctx.clientRequest.method, headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export const protocols = {
  openai_video: {
    decodeRequest: function(ctx) {
      if (!ctx.body || (ctx.body.kind !== "json" && ctx.body.kind !== "multipart")) throw new Error("JSON or multipart body required");
      const req = ctx.body.kind === "json" ? ctx.body.value : Object.assign({}, ctx.body.fields || {});
      if (ctx.body.kind === "multipart") {
        for (const key of Object.keys(req)) if (Array.isArray(req[key])) req[key] = req[key][0];
        if (req.images && typeof req.images === "string") req.images = [req.images];
        if (req.audios && typeof req.audios === "string") req.audios = [req.audios];
      }
      if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request body must be an object");
      const model = text(req.model || ctx.model);
      if (!model) throw new Error("model is required");
      return { kind: "submit", model: model, action: Array.isArray(req.images) && req.images.length ? "image_to_video" : "text_to_video", requestBody: normalize(req, text(ctx.upstreamModel) || model) };
    },
    render: function(ctx, task) {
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
  }
};
