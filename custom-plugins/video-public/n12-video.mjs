export const meta = {
  apiVersion: 1, key: "n12-video", name: "N12 视频", icon: "text:N12",
  description: { en: "N12 MiniMax H3 and Muse video API", zh: "N12 MiniMax H3 与 Muse 视频接口" },
  version: "1.0.5", author: { name: "DelveSoul" },
  models: ["MiniMax-H3", "muse-video", "MiniMax-H3-N12"],
  fetchMode: "per_task", upstreams: ["vendor", "new_api"], baseUrl: "https://api.tuba.ink",
  usageSchema: {
    seconds: { type: "number", unit: "second", description: { en: "Video duration", zh: "视频时长" } },
    videos: { type: "number", unit: "count", unitLabel: { en: "video", zh: "条" }, description: { en: "Video count", zh: "视频条数" } },
    resolution: { enum: ["720p", "768p", "1080p", "1440p"], description: { en: "Output resolution", zh: "输出分辨率" } }
  },
  protocols: ["openai_video"]
};
function txt(v) { return String(v === undefined || v === null ? "" : v).trim(); }
function normalize(req, model) {
  if (model === "MiniMax-H3-N12") model = "MiniMax-H3";
  req = req || {}; if (!meta.models.includes(model)) throw new Error("unsupported N12 video model");
  if (!txt(req.prompt)) throw new Error("field prompt is required");
  const out = Object.assign({}, req);
  const muse = model === "muse-video", fixed = model === "minimax-h3";
  const raw = req.seconds !== undefined ? req.seconds : req.duration !== undefined ? req.duration : (muse ? 6 : model === "MiniMax-H3" ? 4 : fixed ? 15 : 5);
  const seconds = Number(raw), min = muse ? 1 : fixed ? 15 : model === "MiniMax-H3" ? 4 : 1, max = muse ? 10 : 15;
  if (typeof raw === "boolean" || !Number.isInteger(seconds) || seconds < min || seconds > max) throw new Error("duration is outside model limits");
  const def = muse ? "720p" : fixed ? "768p" : "768p";
  let resolution = txt(req.resolution || def).toLowerCase();
  if (!muse && resolution === "720p") resolution = "768p";
  const allowed = muse ? ["720p"] : model === "minimax-h3-f" ? ["768p","1080p"] : model === "MiniMax-H3" ? ["768p","1440p"] : ["768p","1440p"];
  if (!allowed.includes(resolution)) throw new Error("unsupported resolution for model");
  if (model === "minimax-h3-f" && resolution === "1080p" && seconds > 10) throw new Error("1080p duration cannot exceed 10 seconds");
  out.model = model; out.duration = seconds; out.resolution = resolution; delete out.seconds;
  return out;
}
export function buildSubmitRequest(ctx) {
  const model = txt(ctx.upstreamModel || ctx.model), body = normalize(ctx.requestBody, model);
  return { url: ctx.baseUrl + "/v1/videos", method: "POST", headers: { Authorization: "Bearer " + ctx.apiKey, "Content-Type": "application/json" }, body: body };
}
export function parseSubmitResponse(ctx, resp) { const b = resp.body || {}, id = b.id || b.task_id; if (!id) throw new Error("task_id is empty"); return { taskId: id, taskData: b }; }
export function extractUsage(ctx) {
  if (ctx.usagePurpose === "billing_ratios") return null;
  const model = txt(ctx.upstreamModel || ctx.model), b = normalize(ctx.requestBody, model);
  const out = { videos: 1, resolution: b.resolution };
  if (model !== "minimax-h3" && model !== "muse-video") out.seconds = b.duration;
  return out;
}
export function extractUsageOnComplete(task, result, body) {
  if (!result || result.status !== "SUCCESS") return {};
  const model = txt(task.upstreamModel || task.model), b = body || {}, out = { videos: 1 };
  const n = Number(b.duration || b.seconds); if (model !== "minimax-h3" && model !== "muse-video" && Number.isInteger(n) && n > 0 && n <= 15) out.seconds = n;
  const r = txt(b.resolution).toLowerCase(); if (["720p","768p","1080p","1440p"].includes(r)) out.resolution = model !== "muse-video" && r === "720p" ? "768p" : r;
  return out;
}
export function buildQueryRequest(ctx) { return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.taskId), method: "GET", headers: { Authorization: "Bearer " + ctx.apiKey } }; }
export function parseTaskResult(ctx, body) {
  body = body || {}; const map = { queued:"QUEUED", pending:"QUEUED", running:"IN_PROGRESS", processing:"IN_PROGRESS", in_progress:"IN_PROGRESS", succeeded:"SUCCESS", completed:"SUCCESS", failed:"FAILURE", canceled:"FAILURE", cancelled:"FAILURE" };
  const s = map[String(body.status || "").toLowerCase()], out = { status: s || "UNKNOWN" }; if (!s) out.reason = "unrecognized status: " + String(body.status || ""); if (out.status === "FAILURE") out.reason = txt((body.error || {}).message || body.error || body.fail_reason) || "task failed"; return out;
}
export function listArtifacts(task) { return task.status === "SUCCESS" ? [{ key: "video", type: "video" }] : []; }
export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found"); const d = ctx.data || {}, a = Array.isArray(d.results) ? d.results : [], u = txt(d.video_url || d.url || (a[0] || {}).url || (d.content || {}).video_url);
  if (/^https:\/\//i.test(u)) return { url: u, method: ctx.clientRequest.method, credentialless: true };
  return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.upstreamTaskId) + "/content", method: ctx.clientRequest.method, headers: { Authorization: "Bearer " + ctx.apiKey } };
}
export const protocols = { openai_video: { decodeRequest: function(ctx) {
  if (!ctx.body || ctx.body.kind !== "json") throw new Error("JSON body required"); const req = ctx.body.value; if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request body must be an object");
  const model = txt(req.model || ctx.model); return { kind: "submit", model: model, action: "text_to_video", requestBody: normalize(req, txt(ctx.upstreamModel) || model) };
}, render: function(ctx, task) {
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
  } } };
