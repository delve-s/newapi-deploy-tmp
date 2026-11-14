export const meta = {
  apiVersion: 1, key: "n10-sd", name: "N10 SD 视频", icon: "text:N10",
  description: { en: "N10 official SD video models", zh: "N10官方直连 SD 视频模型" },
  version: "1.0.6", author: { name: "DelveSoul" },
  models: ["官方直连sd2.5(满血全参不排队720P)", "官方直连sd2.5(满血全参不排队480P)", "官方直连sd2.0(mini全参不排队480P)", "官方直连sd2.0(mini全参不排队720P)", "官方直连sd2.0(fast全参不排队720P)", "官转长期稳定全能sd2.5(只卡真人30-10-10/480P)", "SVIP系列/官转-高质量/SD2.0mini", "SVIP系列/官转-高质量/SD2.0fast"],
  fetchMode: "per_task", upstreams: ["vendor", "new_api"], baseUrl: "https://suanliai.top",
  allowedHosts: ["canvas.delvesoul.icu", "delvesoul.icu", "canvas.delvesoul.com", "s2.delvesoul.com"],
  usageSchema: {
    input_video_seconds: { type: "number", unit: "second", description: { en: "Reference video duration", zh: "参考视频时长" } },
    seconds: { type: "number", unit: "second", description: { en: "Video duration", zh: "视频时长" } },
    videos: { type: "number", unit: "count", unitLabel: { en: "video", zh: "条" }, description: { en: "Video count", zh: "视频条数" } },
    resolution: { enum: ["480p", "720p"], description: { en: "Output resolution", zh: "输出分辨率" } }
  },
  protocols: ["openai_video"]
};
function txt(v) { return String(v === undefined || v === null ? "" : v).trim(); }
function normalize(req, model) {
  req = req || {}; if (!meta.models.includes(model)) throw new Error("unsupported N10 SD model");
  if (!txt(req.prompt)) throw new Error("field prompt is required");
  const out = Object.assign({}, req), r = model.indexOf("480P") >= 0 ? "480p" : "720p";
  const raw = req.seconds !== undefined ? req.seconds : req.duration !== undefined ? req.duration : 5;
  const seconds = Number(raw);
  if (typeof raw === "boolean" || !Number.isInteger(seconds) || seconds < 1 || seconds > 15) throw new Error("duration must be an integer between 1 and 15");
  if (req.n !== undefined && Number(req.n) !== 1) throw new Error("only one video per request is supported");
  if (req.resolution !== undefined && String(req.resolution).toLowerCase() !== r) throw new Error("model requires resolution " + r);
  out.model = model; out.duration = seconds; out.resolution = r; delete out.seconds;
  return out;
}
// Each poll probes one reference, so three references stay within the host's
// four-fetch-per-hook limit. Only server-read bytes determine billable time.
const REF_MAX_SECONDS = 15;
const REF_HOSTS = ["canvas.delvesoul.icu", "delvesoul.icu", "canvas.delvesoul.com", "s2.delvesoul.com", "suanliai.top"];
function referenceCharged(model) { return meta.models.indexOf(model) >= 0 && model.indexOf("官方直连") === 0; }
function referenceURLs(req) {
  const urls = [];
  function add(v) {
    if (v && typeof v === "object") v = v.url || v.value || (v.video_url || {}).url || v.video_url;
    if (typeof v !== "string" || !v.trim()) throw new Error("reference video must be an absolute HTTPS URL");
    const u = v.trim(), m = /^https:\/\/([^/?#]+)(?:[/?#]|$)/i.exec(u);
    if (!m || m[1].indexOf("@") >= 0 || REF_HOSTS.indexOf(m[1].toLowerCase().replace(/:443$/, "")) < 0)
      throw new Error("reference video host is not configured for duration metering; upload the video to canvas storage first");
    urls.push(u);
  }
  function walk(v, depth) {
    if (!v || typeof v !== "object") return;
    if (depth > 12) throw new Error("reference video request nesting is too deep");
    if (Array.isArray(v)) { v.forEach(x => walk(x, depth + 1)); return; }
    for (const k of Object.keys(v)) {
      const x = v[k];
      if (["videos", "video_urls", "reference_videos", "referenceVideos"].indexOf(k) >= 0) {
        if (x === undefined || x === null) continue;
        if (!Array.isArray(x)) throw new Error(k + " must be an array");
        x.forEach(add);
      } else if (["video_url", "reference_video", "reference_video_url"].indexOf(k) >= 0) {
        if (x !== undefined && x !== null && x !== "") add(x);
      } else walk(x, depth + 1);
    }
  }
  walk(req, 0);
  if (urls.length > 3) throw new Error("at most three reference videos are supported");
  return urls;
}
function b32(b, p) { return b[p] * 16777216 + b[p + 1] * 65536 + b[p + 2] * 256 + b[p + 3]; }
function b64(b, p) { const n = b32(b, p) * 4294967296 + b32(b, p + 4); if (!Number.isSafeInteger(n)) throw new Error("invalid video metadata size"); return n; }
function atom(b, p, end) {
  if (p < 0 || p + 8 > end) return null;
  let size = b32(b, p), head = 8;
  if (size === 1) { if (p + 16 > end) return null; size = b64(b, p + 8); head = 16; }
  if (size === 0) size = end - p;
  if (size < head) throw new Error("invalid video container metadata");
  return { size: size, head: head, type: String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]) };
}
function movieMillis(b, start, end) {
  for (let p = start, count = 0; p + 8 <= end && count++ < 256;) {
    const a = atom(b, p, end); if (!a) break;
    if (a.type === "mvhd") {
      const q = p + a.head, v = b[q];
      if ((v !== 0 && v !== 1) || q + (v === 1 ? 32 : 20) > end) throw new Error("incomplete video duration metadata");
      const scale = b32(b, q + (v === 1 ? 20 : 12));
      const duration = v === 1 ? b64(b, q + 24) : b32(b, q + 16);
      if (!scale || !duration || duration === 4294967295) throw new Error("video duration is unavailable");
      return Math.round(duration * 1000 / scale);
    }
    p += a.size;
  }
  return 0;
}
function vint(b, p, id) {
  if (p >= b.length || !b[p]) return null;
  let n = 1, mask = 128;
  while (!(b[p] & mask) && n < 8) { n++; mask >>= 1; }
  if (p + n > b.length || (id && n > 4)) return null;
  let value = id ? b[p] : b[p] & (mask - 1);
  for (let i = 1; i < n; i++) value = value * 256 + b[p + i];
  return { n: n, value: value };
}
function webmMillis(b) {
  if (b32(b, 0) !== 440786851) return 0;
  // Segment Info is a top-level EBML element; do not scan arbitrary payload.
  let p = 0;
  for (let count = 0; p + 2 < b.length && count++ < 256;) {
    const id = vint(b, p, true); if (!id) break;
    const sz = vint(b, p + id.n, false); if (!sz) break;
    const start = p + id.n + sz.n, end = Math.min(start + sz.value, b.length);
    if (id.value === 408125543) { p = start; continue; } // Segment
    if (id.value === 357149030) {
      let scale = 1000000, duration = NaN;
      for (let q = start; q + 2 < end;) {
        const a = vint(b, q, true); if (!a) break;
        const z = vint(b, q + a.n, false); if (!z) break;
        const pos = q + a.n + z.n; if (pos + z.value > end) break;
        if (a.value === 2807729) { scale = 0; for (let i = 0; i < z.value; i++) scale = scale * 256 + b[pos + i]; }
        if (a.value === 17545 && (z.value === 4 || z.value === 8)) {
          const dv = new DataView(b.buffer, b.byteOffset + pos, z.value);
          duration = z.value === 4 ? dv.getFloat32(0, false) : dv.getFloat64(0, false);
        }
        q = pos + z.value;
      }
      return Math.round(duration * scale / 1000000);
    }
    p = start + sz.value;
  }
  return 0;
}
function probeReferenceMillis(url) {
  let reads = 0, chunk = { start: 0, bytes: new Uint8Array(0) };
  function read(start, size) {
    if (++reads > 4) throw new Error("reference video metadata requires too many reads");
    const resp = utils.fetch({ url: url, headers: { Range: "bytes=" + start + "-" + (start + size - 1) }, responseType: "bytes" });
    if (resp.status !== 206 && resp.status !== 200) throw new Error("reference video duration read failed: HTTP " + resp.status);
    let first = 0;
    if (resp.status === 206) {
      const range = /^bytes (\d+)-/.exec(resp.headers["Content-Range"] || resp.headers["content-range"] || "");
      if (!range || Number(range[1]) !== start) throw new Error("invalid video byte range response");
      first = Number(range[1]);
    }
    chunk = { start: first, bytes: new Uint8Array(resp.body) };
  }
  read(0, 65536);
  if (chunk.bytes.length >= 4 && b32(chunk.bytes, 0) === 440786851) {
    let ms = webmMillis(chunk.bytes);
    if (!ms) { read(0, 1048576); ms = webmMillis(chunk.bytes); }
    return checkedReferenceMillis(ms);
  }
  for (let offset = 0, count = 0; count++ < 64;) {
    if (offset < chunk.start || offset + 16 > chunk.start + chunk.bytes.length) read(offset, 65536);
    let local = offset - chunk.start, a = atom(chunk.bytes, local, chunk.bytes.length);
    if (!a) break;
    if (a.type === "moov") {
      let ms = movieMillis(chunk.bytes, local + a.head, Math.min(local + a.size, chunk.bytes.length));
      if (!ms && local + a.size > chunk.bytes.length) {
        read(offset, Math.min(a.size, 1048576)); local = offset - chunk.start;
        a = atom(chunk.bytes, local, chunk.bytes.length);
        if (a) ms = movieMillis(chunk.bytes, local + a.head, Math.min(local + a.size, chunk.bytes.length));
      }
      return checkedReferenceMillis(ms);
    }
    offset += a.size;
  }
  throw new Error("reference video duration cannot be read; use a standard MP4, MOV or WebM file");
}
function checkedReferenceMillis(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > REF_MAX_SECONDS * 1000)
    throw new Error("reference video duration must be measurable and at most 15 seconds");
  return ms;
}
function referenceState(ctx) {
  const model = String(ctx.upstreamModel || ctx.model || "");
  return { reference_meter_version: 1, reference_urls: referenceCharged(model) ? referenceURLs(ctx.requestBody || {}) : [], reference_millis: [] };
}
function measuredState(task, result) {
  const s = (result && result.plugin_state) || (task && task.state);
  return s && typeof s === "object" && s.reference_meter_version === 1 ? s : null;
}



export function buildSubmitRequest(ctx) {
  const model = String(ctx.upstreamModel || ctx.model || ""), body = normalize(ctx.requestBody, model);
  if (referenceCharged(model)) referenceURLs(body);
  return { url: ctx.baseUrl + "/v1/videos", method: "POST", headers: { Authorization: "Bearer " + ctx.apiKey, "Content-Type": "application/json" }, body: body };
}
export function parseSubmitResponse(ctx, resp) {
  const b = resp.body || {}, id = b.id || b.task_id; if (!id) throw new Error("task_id is empty");
  return { taskId: id, taskData: b, state: referenceState(ctx) };
}
export function extractUsage(ctx) {
  if (ctx.usagePurpose === "billing_ratios") return null;
  const model = String(ctx.upstreamModel || ctx.model || ""), b = normalize(ctx.requestBody, model);
  return { seconds: b.duration, videos: 1, resolution: b.resolution, input_video_seconds: referenceCharged(model) ? referenceURLs(b).length * REF_MAX_SECONDS : 0 };
}
export function extractUsageOnComplete(task, result, body) {
  if (!result || result.status !== "SUCCESS") return {};
  const b = body || {}, n = Number(b.duration || b.seconds), out = {};
  if (Number.isInteger(n) && n >= 1 && n <= 15) out.seconds = n;
  const r = txt(b.resolution).toLowerCase(); if (r === "480p" || r === "720p") out.resolution = r;
  const s = measuredState(task, result);
  if (s) {
    if (!Array.isArray(s.reference_urls) || !Array.isArray(s.reference_millis) || s.reference_urls.length !== s.reference_millis.length)
      throw new Error("reference video metering is incomplete");
    const millis = s.reference_millis.reduce((sum, ms) => sum + checkedReferenceMillis(ms), 0);
    out.input_video_seconds = Math.ceil(millis / 1000);
  }
  return out;
}
export function buildQueryRequest(ctx) {
  return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.taskId), method: "GET", headers: { Authorization: "Bearer " + ctx.apiKey } };
}
export function parseTaskResult(ctx, body) {
  body = body || {}; const map = { queued:"QUEUED", pending:"QUEUED", running:"IN_PROGRESS", processing:"IN_PROGRESS", in_progress:"IN_PROGRESS", succeeded:"SUCCESS", completed:"SUCCESS", failed:"FAILURE", canceled:"FAILURE", cancelled:"FAILURE" };
  const status = map[String(body.status || "").toLowerCase()], out = { status: status || "UNKNOWN" };
  if (!status) out.reason = "unrecognized status: " + String(body.status || "");
  if (out.status === "FAILURE") out.reason = txt(body.error) || "task failed";
  const s = ctx.state;
  if (s && s.reference_meter_version === 1 && out.status !== "FAILURE") {
    const next = { reference_meter_version: 1, reference_urls: s.reference_urls.slice(), reference_millis: s.reference_millis.slice() };
    if (next.reference_millis.length < next.reference_urls.length)
      next.reference_millis.push(probeReferenceMillis(next.reference_urls[next.reference_millis.length]));
    out.state = next;
    if (out.status === "SUCCESS" && next.reference_millis.length < next.reference_urls.length) {
      out.status = "IN_PROGRESS"; out.reason = "reference_video_metering_pending";
    }
  }
  return out;
}
export function listArtifacts(task) { return task.status === "SUCCESS" ? [{ key: "video", type: "video" }] : []; }
export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const d = ctx.data || {}, arr = Array.isArray(d.results) ? d.results : [], u = txt(d.video_url || d.url || (arr[0] || {}).url || (d.content || {}).video_url);
  if (/^https:\/\//i.test(u)) return { url: u, method: ctx.clientRequest.method, credentialless: true };
  return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.upstreamTaskId) + "/content", method: ctx.clientRequest.method, headers: { Authorization: "Bearer " + ctx.apiKey } };
}
export const protocols = { openai_video: { decodeRequest: function(ctx) {
  if (!ctx.body || (ctx.body.kind !== "json" && ctx.body.kind !== "multipart")) throw new Error("JSON or multipart body required");
  const req = ctx.body.kind === "json" ? ctx.body.value : Object.assign({}, ctx.body.fields || {});
  if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request body must be an object");
  const model = txt(req.model || ctx.model); if (!model) throw new Error("model is required");
  return { kind: "submit", model: model, action: "text_to_video", requestBody: normalize(req, txt(ctx.upstreamModel) || model) };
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
