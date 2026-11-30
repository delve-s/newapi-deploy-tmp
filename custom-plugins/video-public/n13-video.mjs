const mapping = {};
for (const variant of ["fast", "mini"]) for (const resolution of ["480p", "720p"])
  mapping["Seedance2.0-" + variant + "-" + resolution + "-N13"] = "全能2.0-" + variant + "-" + resolution;
mapping["Seedance2.0-720p-N13"] = "全能2.0-720p";
mapping["Seedance2.5-720p-N13"] = "全能2.5-720p";
const requestSpecs = {
  "LG-sd2.0-fast-EC": {
    resolutions:["720p"],min:5,max:15,exclude:[],images:9,audios:0,videos:0,total:9,minImages:0,promptMax:0,audioRequires:""
  },
  "P-sd25-720p-30s": {
    resolutions:["720p"],min:4,max:30,exclude:[],images:30,audios:10,videos:10,total:50,minImages:0,promptMax:0,audioRequires:"",ratioField:"aspect_ratio"
  },
  "L-Sd2.5--flash-10-5-5-支持人脸": {
    resolutions:["480p","720p"],min:4,max:30,exclude:[],images:10,audios:5,videos:5,total:20,minImages:0,promptMax:0,audioRequires:"",billingUnit:"seconds"
  },
  "L-Sd2.5-30-10-10-支持人脸": {
    resolutions:["480p","720p","1080p"],min:4,max:30,exclude:[],images:30,audios:10,videos:10,total:50,minImages:0,promptMax:0,audioRequires:"",billingUnit:"seconds"
  },
  "H-特M-Sd2.0-mini-按条": {
    "resolutions": [
      "720p"
    ],
    "min": 4,
    "max": 15,
    "exclude": [],
    "images": 9,
    "audios": 3,
    "videos": 3,
    "total": 12,
    "minImages": 0,
    "promptMax": 5000,
    "audioRequires": "image"
  },
  "H-特M-Sd2.0-fast-按条": {
    "resolutions": [
      "480p",
      "720p"
    ],
    "min": 4,
    "max": 15,
    "exclude": [],
    "images": 9,
    "audios": 3,
    "videos": 3,
    "total": 12,
    "minImages": 0,
    "promptMax": 5000,
    "audioRequires": "image"
  },
  "H-特M-Sd2.0-满血-按条": {
    "resolutions": [
      "480p",
      "720p",
      "1080p",
      "4k"
    ],
    "min": 4,
    "max": 15,
    "exclude": [],
    "images": 9,
    "audios": 3,
    "videos": 3,
    "total": 12,
    "minImages": 0,
    "promptMax": 5000,
    "audioRequires": "image"
  },
  "H-特M-Sd2.5-全参-按条": {
    "resolutions": [
      "480p",
      "720p"
    ],
    "min": 5,
    "max": 30,
    "exclude": [],
    "images": 30,
    "audios": 10,
    "videos": 10,
    "total": 50,
    "minImages": 0,
    "promptMax": 5000,
    "audioRequires": "visual"
  },
  "X-sd2.5-无限并发版-满血满参": {
    "resolutions": [
      "480p",
      "720p"
    ],
    "min": 4,
    "max": 30,
    "exclude": [],
    "images": 30,
    "audios": 10,
    "videos": 10,
    "total": 50,
    "minImages": 0,
    "promptMax": 30000,
    "audioRequires": ""
  },
  "H-官转-Sd-2.0-mini-支持人脸": {
    "resolutions": [
      "480p",
      "720p"
    ],
    "min": 4,
    "max": 15,
    "exclude": [
      12
    ],
    "images": 9,
    "audios": 3,
    "videos": 3,
    "total": 15,
    "minImages": 1,
    "promptMax": 5000,
    "audioRequires": "visual"
  },
  "H-官转-官转-Sd-2.0-fast-支持人脸": {
    "resolutions": [
      "480p",
      "720p"
    ],
    "min": 4,
    "max": 15,
    "exclude": [
      12
    ],
    "images": 9,
    "audios": 3,
    "videos": 3,
    "total": 15,
    "minImages": 1,
    "promptMax": 15000,
    "audioRequires": "visual"
  },
  "H-官转-Sd-2.0-满血-支持人脸": {
    "resolutions": [
      "480p",
      "720p"
    ],
    "min": 4,
    "max": 15,
    "exclude": [
      12
    ],
    "images": 9,
    "audios": 3,
    "videos": 3,
    "total": 15,
    "minImages": 1,
    "promptMax": 5000,
    "audioRequires": "visual"
  }
};
const requestAliases = {
  "Seedance2.0-fast-轻享-N13": "LG-sd2.0-fast-EC",
  "Seedance2.5-长时-N13": "P-sd25-720p-30s",
  "Seedance2.5-flash-N13": "L-Sd2.5--flash-10-5-5-支持人脸",
  "Seedance2.5-满参-N13": "L-Sd2.5-30-10-10-支持人脸",
  "Seedance2.0-mini-标准-N13": "H-特M-Sd2.0-mini-按条",
  "Seedance2.0-fast-标准-N13": "H-特M-Sd2.0-fast-按条",
  "Seedance2.0-标准-N13": "H-特M-Sd2.0-满血-按条",
  "Seedance2.5-标准-N13": "H-特M-Sd2.5-全参-按条",
  "Seedance2.5-扩展-N13": "X-sd2.5-无限并发版-满血满参",
  "Seedance2.0-mini-图生-N13": "H-官转-Sd-2.0-mini-支持人脸",
  "Seedance2.0-fast-图生-N13": "H-官转-官转-Sd-2.0-fast-支持人脸",
  "Seedance2.0-图生-N13": "H-官转-Sd-2.0-满血-支持人脸"
};
Object.assign(mapping, requestAliases);
const requestUsageSchema = spec => {
  const schema={resolution:{enum:spec.resolutions,description:{en:"Output video resolution",zh:"输出视频分辨率"}}};
  if (spec.billingUnit === "seconds") schema.seconds={type:"number",unit:"second",description:{en:"Video generation unit price",zh:"视频生成单价"}};
  else schema.requests={type:"number",unit:"count",unitLabel:{en:"video",zh:"条"},description:{en:"Video generation unit price",zh:"视频生成单价"}};
  return schema;
};
const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
export const meta = {
  apiVersion: 1, key: "n13-video", name: "N13 视频", icon: "text:N13",
  description: { en: "N13 video task adapter", zh: "N13 视频任务接口" },
  version: "1.3.0", author: { name: "DelveSoul" },
  models: Object.keys(mapping).concat(Object.values(mapping)),
  fetchMode: "per_task", upstreams: ["vendor", "new_api"], baseUrl: "https://xdfd22.top",
  protocols: ["openai_video"],
  usageProfiles: Object.keys(requestSpecs).map(target => ({models:[target,...Object.keys(requestAliases).filter(alias => requestAliases[alias] === target)],schema:requestUsageSchema(requestSpecs[target])})),
  usageSchema: {
    seconds: { type: "number", unit: "second", description: { en: "Video generation unit price", zh: "视频生成单价" } },
    resolution: { enum: ["480p", "720p"], description: { en: "Resolution", zh: "分辨率" } }
  }
};
function text(v) { return String(v === undefined || v === null ? "" : v).trim(); }
function base(ctx) { return text(ctx.baseUrl).replace(/\/+$/, "").replace(/\/v1$/, ""); }
function auth(ctx) { return { Authorization: "Bearer " + ctx.apiKey, "User-Agent": "Mozilla/5.0" }; }
function unwrap(body) { return body && body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : body || {}; }
function normalize(req, model) {
  model = mapping[model] || model;
  if (!Object.values(mapping).includes(model)) throw new Error("unsupported N13 model");
  if (requestSpecs[model]) return normalizeRequest(req, model, requestSpecs[model]);
  if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request must be an object");
  if (!text(req.prompt)) throw new Error("prompt is required");
  if (req.n !== undefined && Number(req.n) !== 1) throw new Error("one video per request required");
  if (req.seconds !== undefined && req.duration !== undefined && Number(req.seconds) !== Number(req.duration)) throw new Error("seconds and duration conflict");
  const raw = req.seconds === undefined ? (req.duration === undefined ? 5 : req.duration) : req.seconds;
  const seconds = Number(raw), resolution = model.endsWith("480p") ? "480p" : "720p";
  const is25 = model === "全能2.5-720p", maxSeconds = is25 ? 30 : 15;
  if (typeof raw === "boolean" || !Number.isInteger(seconds) || seconds < 4 || seconds > maxSeconds) throw new Error("duration must be an integer from 4 to " + maxSeconds);
  if (req.resolution !== undefined && text(req.resolution).toLowerCase() !== resolution) throw new Error("resolution conflicts with model");
  if (req.ratio !== undefined && req.aspect_ratio !== undefined && req.ratio !== req.aspect_ratio) throw new Error("ratio and aspect_ratio conflict");
  const ratio = req.ratio === undefined ? (req.aspect_ratio === undefined ? "16:9" : req.aspect_ratio) : req.ratio;
  if (!ratios.includes(ratio)) throw new Error("unsupported ratio");
  if (req.content || req.image || req.input_reference) throw new Error("use HTTPS URL arrays: images, videos, audios");
  const out = { model, prompt: req.prompt, seconds, resolution, ratio };
  for (const pair of [["images", is25 ? 30 : 9], ["videos", is25 ? 10 : 3], ["audios", is25 ? 10 : 3]]) {
    const value = req[pair[0]];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length > pair[1] || value.some(u => typeof u !== "string" || !/^https:\/\/[^\s/]+\//i.test(u))) throw new Error("invalid " + pair[0] + " HTTPS URL array");
    if (value.length) out[pair[0]] = value.slice();
  }
  return out;
}
function normalizeRequest(req, model, spec) {
  if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request must be an object");
  if (typeof req.prompt !== "string" || !req.prompt.trim() || (spec.promptMax > 0 && req.prompt.length > spec.promptMax)) throw new Error("prompt must be nonempty and within the selected model character limit");
  if (req.n !== undefined && (typeof req.n === "boolean" || !["string","number"].includes(typeof req.n) || Number(req.n) !== 1)) throw new Error("one video per request required");
  if (req.seconds !== undefined && req.duration !== undefined && Number(req.seconds) !== Number(req.duration)) throw new Error("seconds and duration conflict");
  const raw = req.seconds === undefined ? (req.duration === undefined ? 5 : req.duration) : req.seconds;
  const seconds = Number(raw);
  if (!["string","number"].includes(typeof raw) || !Number.isInteger(seconds) || seconds < spec.min || seconds > spec.max || spec.exclude.includes(seconds)) throw new Error("duration is not supported by the selected model");
  const requestedResolution = req.resolution === undefined ? "720p" : text(req.resolution).toLowerCase();
  const resolution = requestedResolution === "2160p" ? "4k" : requestedResolution;
  if (!spec.resolutions.includes(resolution)) throw new Error("resolution is not supported by the selected model");
  if (req.ratio !== undefined && req.aspect_ratio !== undefined && req.ratio !== req.aspect_ratio) throw new Error("ratio and aspect_ratio conflict");
  const ratio = req.ratio === undefined ? (req.aspect_ratio === undefined ? "16:9" : req.aspect_ratio) : req.ratio;
  if (!ratios.includes(ratio)) throw new Error("unsupported ratio");
  if (req.content || req.image || req.input_reference) throw new Error("use HTTPS URL arrays: images, videos, audios");
  const out = {model,prompt:req.prompt,seconds,resolution,ratio};
  if (spec.ratioField === "aspect_ratio") {
    out.aspect_ratio=ratio;
    delete out.ratio;
  }
  let total = 0;
  const seen = new Set();
  for (const key of ["images","audios","videos"]) {
    const value = req[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length > spec[key]) throw new Error("too many or invalid " + key);
    for (const url of value) {
      if (typeof url !== "string" || !/^https:\/\/[^\s/?#:@]+(?::[0-9]{1,5})?\/[^\s]*$/.test(url)) throw new Error("invalid " + key + " HTTPS URL array");
      if (seen.has(url)) throw new Error("reference URLs must be unique");
      seen.add(url);
    }
    total += value.length;
    if (value.length) out[key] = value.slice();
  }
  if (total > spec.total) throw new Error("total reference count exceeds the selected model limit");
  if ((out.images || []).length < spec.minImages) throw new Error("at least one reference image is required");
  if ((out.audios || []).length && spec.audioRequires) {
    const hasImage = (out.images || []).length > 0, hasVideo = (out.videos || []).length > 0;
    if (!hasImage && (spec.audioRequires === "image" || !hasVideo)) throw new Error("audio references require " + (spec.audioRequires === "image" ? "a reference image" : "a reference image or video"));
  }
  return out;
}
export function buildSubmitRequest(ctx) {
  if (ctx.action === "remix" || (ctx.files || []).length) throw new Error("use HTTPS reference URLs for a new video");
  return { url: base(ctx) + "/v1/videos", method: "POST", headers: Object.assign(auth(ctx), { "Content-Type": "application/json" }), body: normalize(ctx.requestBody, text(ctx.upstreamModel || ctx.model)) };
}
export function parseSubmitResponse(ctx, resp) {
  const b = unwrap(resp.body), id = b.id || b.task_id;
  if (typeof id !== "string" || !id.startsWith("task_")) throw new Error("upstream task ID missing; check task history before resubmitting");
  return { taskId: id, taskData: b };
}
export function extractUsage(ctx) {
  if (ctx.usagePurpose === "billing_ratios") return null;
  const b = normalize(ctx.requestBody, text(ctx.upstreamModel || ctx.model));
  return requestSpecs[b.model] && requestSpecs[b.model].billingUnit !== "seconds" ? {requests:1,resolution:b.resolution} : { seconds: b.seconds, resolution: b.resolution };
}
export function buildQueryRequest(ctx) {
  return { url: base(ctx) + "/v1/tasks/" + encodeURIComponent(ctx.taskId), method: "GET", headers: auth(ctx) };
}
export function parseTaskResult(ctx, body) {
  const b = unwrap(body), status = text(b.status).toUpperCase();
  if (b.task_id && b.task_id !== ctx.taskId) throw new Error("upstream task ID mismatch");
  const statuses = { NOT_START: "QUEUED", SUBMITTED: "QUEUED", QUEUED: "QUEUED", IN_PROGRESS: "IN_PROGRESS", SUCCESS: "SUCCESS", FAILURE: "FAILURE", UNKNOWN: "UNKNOWN" };
  const out = { status: statuses[status] || "UNKNOWN" };
  if (b.progress) out.progress = text(b.progress);
  if (out.status === "FAILURE") out.reason = text(b.fail_reason || (b.error || {}).message || b.message) || "video generation failed";
  return out;
}
export function listArtifacts(task) { return task.status === "SUCCESS" ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : []; }
export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const response = utils.fetch({ url: base(ctx) + "/v1/tasks/" + encodeURIComponent(ctx.upstreamTaskId) + "/artifacts", method: "GET", headers: auth(ctx) });
  if (response.status !== 200) throw new Error("upstream artifact list HTTP " + response.status);
  const b = unwrap(response.body);
  if (b.task_id && b.task_id !== ctx.upstreamTaskId) throw new Error("artifact task ID mismatch");
  const video = (b.artifacts || []).find(a => a.type === "video");
  let url = text(video && video.content_url || b.legacy_content_url);
  if (url.startsWith("/")) url = base(ctx) + url;
  if (!url.startsWith(base(ctx) + "/v1/") || !/^https:\/\//i.test(url)) throw new Error("upstream signed video URL missing or invalid");
  return { url, method: (ctx.clientRequest || {}).method || "GET", credentialless: true };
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
    const model = text(ctx.model || (req || {}).model), out = normalize(req, text(ctx.upstreamModel) || model);
    return { kind: "submit", model, action: (out.images || []).length || (out.videos || []).length ? "image_to_video" : "text_to_video", requestBody: out };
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
