// Adapted from QuantumNous/new-api Sora plugin at e835b1bfc43b565d625537830dbfb19328925134.
export const meta = {"apiVersion": 1, "key": "n01-sd20", "name": "N01 SD2.0 视频", "icon": "text:N01", "description": {"en": "N01 SD2.0 OpenAI video API with duration and video-count usage", "zh": "N01 SD2.0 视频接口，支持按秒和按条用量"}, "version": "1.0.3", "author": {"name": "DelveSoul"}, "models": ["sd2.0-c1", "sd2.0-c2", "sd2.0-c3", "sd2.0-c4", "sd2.0-c5", "sd2.0-c6", "sd2.0-c7", "sd2.0-c8", "sd2.0-c9"], "fetchMode": "per_task", "upstreams": ["vendor", "new_api"], "baseUrl": "https://api.yingce.tv", "usageSchema": {"resolution": {"enum": ["480P", "720P"], "description": {"en": "Output video resolution", "zh": "输出视频分辨率"}, "enumLabels": {"480P": {"en": "480P", "zh": "480P"}, "720P": {"en": "720P", "zh": "720P"}}}, "seconds": {"type": "number", "unit": "second", "description": {"en": "Video generation unit price", "zh": "视频生成单价"}}, "size": {"enum": ["720x1280", "1280x720", "1792x1024", "1024x1792"], "description": {"en": "Output video dimensions", "zh": "输出视频尺寸"}, "enumLabels": {"1024x1792": {"en": "1024x1792", "zh": "1024x1792"}, "1280x720": {"en": "1280x720", "zh": "1280x720"}, "1792x1024": {"en": "1792x1024", "zh": "1792x1024"}, "720x1280": {"en": "720x1280", "zh": "720x1280"}}}, "videos": {"type": "number", "unit": "count", "unitLabel": {"en": "video", "zh": "条"}, "description": {"en": "Video generation unit price", "zh": "视频生成单价"}}}, "protocols": [{"name": "openai_responses", "supports": ["stream", "sync", "background"]}, "openai_video"]};

function trimmed(value) {
  return String(value || "").trim();
}

function responsesInput(req) {
  const texts = [],
    images = [];
  const input = req.input;
  if (typeof input === "string") texts.push(input);
  else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string") {
        texts.push(item);
        continue;
      }
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const content = item.content === undefined ? [item] : Array.isArray(item.content) ? item.content : [item.content];
      for (const part of content) {
        if (typeof part === "string") {
          texts.push(part);
          continue;
        }
        if (!part || typeof part !== "object" || Array.isArray(part)) continue;
        if (["input_text", "text"].includes(part.type) && typeof part.text === "string") texts.push(part.text);
        if (["input_image", "image_url"].includes(part.type)) {
          let image = part.image_url;
          if (image && typeof image === "object") image = image.url;
          if (trimmed(image)) images.push(trimmed(image));
        }
      }
    }
  }
  return {
    prompt: texts
      .filter(function (text) {
        return trimmed(text);
      })
      .join("\n"),
    images: images,
  };
}

function responsesVideoText(ctx) {
  const artifact = ctx && ctx.artifacts && ctx.artifacts.video;
  const url = trimmed(artifact && artifact.url);
  if (!url) throw new Error("video artifact is unavailable");
  const escaped = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return '<video controls src="' + escaped + '"></video>';
}


function normalized(req, model) {
  req = req || {};
  if (!meta.models.includes(model)) throw new Error("unsupported SD2.0 model");
  const out = Object.assign({}, req);
  const min = ["sd2.0-c1", "sd2.0-c7"].includes(model) ? 10 : ["sd2.0-c5", "sd2.0-c8", "sd2.0-c9"].includes(model) ? 4 : 5;
  const raw = req.seconds !== undefined ? req.seconds : req.duration !== undefined ? req.duration : Math.max(min, 5);
  const seconds = Number(raw);
  if (typeof raw === "boolean" || raw === null || !Number.isInteger(seconds) || seconds < min || seconds > 15)
    throw new Error("seconds must be an integer between " + min + " and 15 for " + model);
  if (req.seconds !== undefined && req.duration !== undefined && Number(req.seconds) !== Number(req.duration))
    throw new Error("seconds and duration must match");
  if (req.n !== undefined && Number(req.n) !== 1) throw new Error("only one video per request is supported");
  if (!trimmed(req.prompt)) throw new Error("field prompt is required");
  const requiredResolution = model === "sd2.0-c8" ? "480P" : "720P";
  const resolution = trimmed(req.resolution || (req.metadata || {}).resolution || requiredResolution).toUpperCase();
  if (resolution !== requiredResolution) throw new Error(model + " requires resolution " + requiredResolution);
  out.seconds = seconds;
  delete out.duration;
  out.resolution = resolution.toLowerCase();
  if (req.size !== undefined && !meta.usageSchema.size.enum.includes(req.size)) throw new Error("unsupported size");
  if (req.metadata !== undefined && (!req.metadata || typeof req.metadata !== "object" || Array.isArray(req.metadata))) throw new Error("metadata must be an object");
  return out;
}

function requestValues(req, model) {
  const values = normalized(req, model);
  values.model = model;
  return values;
}

export function buildSubmitRequest(ctx) {
  const req = ctx.requestBody || {};
  if (!String(req.prompt || "").trim()) throw new Error("field prompt is required");
  if (ctx.action === "remix") throw new Error("remix is not supported for SD2.0");
  const action = ctx.action;
  const headers = { Authorization: "Bearer " + ctx.apiKey };
  if (action === "remix") {
    headers["Content-Type"] = "application/json";
    return { url: ctx.baseUrl + "/v1/videos/" + ctx.originTaskId + "/remix", method: "POST", headers, body: requestValues(req, ctx.upstreamModel), action };
  }
  if ((ctx.files || []).length) {
    const parts = [];
    const values = requestValues(req, ctx.upstreamModel);
    for (const key of Object.keys(values)) {
      if (values[key] !== undefined && values[key] !== null && typeof values[key] !== "object") parts.push({ name: key, value: values[key] });
    }
    if (values.metadata && typeof values.metadata === "object" && !Array.isArray(values.metadata)) {
      parts.push({ name: "metadata", value: JSON.stringify(values.metadata) });
    }
    for (const file of ctx.files) parts.push({ name: file.field, fileRef: file.ref, filename: file.filename });
    return { url: ctx.baseUrl + "/v1/videos", method: "POST", headers, bodyType: "multipart", parts };
  }
  headers["Content-Type"] = "application/json";
  return { url: ctx.baseUrl + "/v1/videos", method: "POST", headers, body: requestValues(req, ctx.upstreamModel) };
}

export function parseSubmitResponse(ctx, resp) {
  const body = resp.body || {};
  const taskId = body.id || body.task_id;
  if (!taskId) throw new Error("task_id is empty");
  return { taskId, taskData: body };
}

export function extractUsage(ctx) {
  if (ctx.usagePurpose === "billing_ratios") return null;
  const req = normalized(ctx.requestBody, ctx.upstreamModel || ctx.model);
  const facts = { seconds: req.seconds, videos: 1, resolution: req.resolution.toUpperCase() };
  if (req.size) facts.size = req.size;
  return facts;
}

export function extractUsageOnComplete(task, taskResult, body) {
  if (!taskResult || taskResult.status !== "SUCCESS") return {};
  body = body || {};
  const facts = { videos: 1 };
  const model = task.upstreamModel || task.model;
  const min = ["sd2.0-c1", "sd2.0-c7"].includes(model) ? 10 : ["sd2.0-c5", "sd2.0-c8", "sd2.0-c9"].includes(model) ? 4 : 5;
  const raw = body.seconds !== undefined ? body.seconds : body.duration;
  const seconds = Number(raw);
  if (typeof raw !== "boolean" && raw !== null && Number.isInteger(seconds) && seconds >= min && seconds <= 15) facts.seconds = seconds;
  const resolution = trimmed(body.resolution || (body.content || {}).resolution).toUpperCase();
  if (["480P","720P"].includes(resolution)) facts.resolution = resolution;
  if (meta.usageSchema.size.enum.includes(body.size)) facts.size = body.size;
  return facts;
}

export function buildQueryRequest(ctx) {
  return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.taskId), method: "GET", headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export function parseTaskResult(ctx, body) {
  const statuses = {
    queued: "QUEUED",
    pending: "QUEUED",
    running: "IN_PROGRESS",
    succeeded: "SUCCESS",
    canceled: "FAILURE",
    processing: "IN_PROGRESS",
    in_progress: "IN_PROGRESS",
    completed: "SUCCESS",
    failed: "FAILURE",
    cancelled: "FAILURE",
  };
  body = body || {};
  const mapped = statuses[String(body.status || "").toLowerCase()];
  const result = { status: mapped || "UNKNOWN" };
  if (!mapped) result.reason = "unrecognized status: " + String(body.status || "");
  if (body.progress > 0 && body.progress < 100) result.progress = body.progress + "%";
  if (result.status === "FAILURE") result.reason = body.error && body.error.message ? body.error.message : "task failed";
  return result;
}

export function listArtifacts(task) {
  return task.status === "SUCCESS" ? [{ key: "video", type: "video" }] : [];
}

export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const data = ctx.data || {};
  const url = trimmed((data.metadata || {}).direct_url || (data.metadata || {}).url || data.video_url || (data.content || {}).video_url || data.url);
  if (/^https:\/\//i.test(url)) return { url: url, method: ctx.clientRequest.method, credentialless: true };
  return { url: ctx.baseUrl + "/v1/videos/" + encodeURIComponent(ctx.upstreamTaskId) + "/content", method: ctx.clientRequest.method, headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export const protocols = {
  openai_responses: {
    decodeRequest: function (ctx) {
      if (!ctx.body || ctx.body.kind !== "json") throw new Error("JSON body required");
      const req = ctx.body.value;
      if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("request body must be an object");
      const model = trimmed(req.model);
      if (!model) throw new Error("model is required");
      if (req.input !== undefined && typeof req.input !== "string" && !Array.isArray(req.input)) throw new Error("input must be a string or array");
      if (req.images !== undefined && !Array.isArray(req.images)) throw new Error("images must be an array");
      if (req.metadata !== undefined && (!req.metadata || typeof req.metadata !== "object" || Array.isArray(req.metadata)))
        throw new Error("metadata must be an object");
      const input = responsesInput(req);
      const prompt = input.prompt || trimmed(req.prompt);
      if (!prompt) throw new Error("input is required");
      const images = [];
      for (const image of [req.image, req.input_reference].concat(req.images || [], input.images)) {
        if (trimmed(image) && !images.includes(trimmed(image))) images.push(trimmed(image));
      }
      const requestBody = { model: model, prompt: prompt };
      if (images.length) requestBody.input_reference = images[0];
      if (Object.prototype.hasOwnProperty.call(req, "seconds")) requestBody.seconds = req.seconds;
      else if (Object.prototype.hasOwnProperty.call(req, "duration")) requestBody.seconds = req.duration;
      if (Object.prototype.hasOwnProperty.call(req, "size")) requestBody.size = req.size;
      if (Object.prototype.hasOwnProperty.call(req, "resolution")) requestBody.resolution = req.resolution;
      if (Object.prototype.hasOwnProperty.call(req, "metadata")) requestBody.metadata = req.metadata;
      return { kind: "submit", model: model, action: images.length ? "image_to_video" : "text_to_video", requestBody: requestBody };
    },
    renderEvents: function (ctx, task, previousState) {
      const status = String(task.status || "UNKNOWN").toUpperCase();
      const value = Number(String(task.progress || "").replace("%", ""));
      const progress = Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
      const state = { status: status, progress: progress };
      if (status === "SUCCESS") {
        const text = responsesVideoText(ctx);
        const events = previousState && previousState.status === status ? [] : [{ type: "output", data: text }];
        return { events: events, state: state, done: true };
      }
      if (status === "FAILURE")
        return { events: [{ type: "error", code: "task_failed", message: task.fail_reason || "task failed" }], state: state, done: true };
      if (previousState && previousState.status === status && previousState.progress === progress) return { events: [], state: state, done: false };
      const event = { type: "progress", message: status.toLowerCase() };
      if (progress !== null) event.progress = progress;
      return { events: [event], state: state, done: false };
    },
    renderFinal: function (ctx, _task) {
      return {
        output: [
          {
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: responsesVideoText(ctx), annotations: [], logprobs: [] }],
          },
        ],
        metadata: { vendor: "n01-sd20" },
      };
    },
  },
};

const legacyRenderers = {
  openai_video: function (task) {
    const statuses = { NOT_START: "queued", SUBMITTED: "queued", QUEUED: "queued", IN_PROGRESS: "in_progress", SUCCESS: "completed", FAILURE: "failed" };
    const output = {
      id: task.task_id,
      object: "video",
      model: (task.properties || {}).origin_model_name || "",
      status: statuses[task.status] || "unknown",
      progress: Number(String(task.progress || "0").replace("%", "")),
      created_at: Number(task.created_at || 0),
    };
    const completedAt = Number(task.finished_at || task.updated_at || 0);
    if (completedAt > 0) output.completed_at = completedAt;
    if (task.status === "FAILURE") {
      output.error = { code: "video_generation_failed", message: "The video generation task failed." };
    }
    return output;
  },
};

protocols.openai_video = {
  decodeRequest: function (ctx) {
    if (!ctx.body || (ctx.body.kind !== "json" && ctx.body.kind !== "multipart")) throw new Error("JSON or multipart body required");
    if (ctx.body.kind === "json") {
      if (!ctx.body.value || Array.isArray(ctx.body.value)) throw new Error("JSON object required");
      const req = ctx.body.value;
      const seconds = req.seconds === undefined ? req.duration : req.seconds;
      if (seconds !== undefined && (!Number.isFinite(Number(seconds)) || Number(seconds) <= 0 || Number(seconds) > 3600))
        throw new Error("seconds must be between 1 and 3600");
      return {
        kind: "submit",
        model: ctx.model,
        action: req.input_reference || req.image ? "image_to_video" : "text_to_video",
        requestBody: Object.assign({}, req, { model: ctx.model }),
      };
    }
    const first = function (name) {
      const values = (ctx.body.fields || {})[name] || [];
      if (values.length > 1) throw new Error(name + " must be provided once");
      return values[0];
    };
    const req = {};
    const fields = ctx.body.fields || {};
    for (const name of Object.keys(fields)) {
      req[name] = first(name);
    }
    let hasInputReferenceFile = false;
    for (const file of ctx.body.files || []) {
      if (file.field !== "input_reference") throw new Error("unexpected file field: " + file.field);
      if (hasInputReferenceFile) throw new Error("input_reference must be provided once");
      hasInputReferenceFile = true;
    }
    if (req.metadata !== undefined) {
      let parsed;
      try {
        parsed = JSON.parse(req.metadata);
      } catch (e) {
        throw new Error("metadata must be a JSON object string");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("metadata must be a JSON object string");
      req.metadata = parsed;
    }
    if (req.seconds !== undefined) req.seconds = Number(req.seconds);
    else if (req.duration !== undefined) req.seconds = Number(req.duration);
    const seconds = req.seconds === undefined ? req.duration : req.seconds;
    if (seconds !== undefined && (!Number.isFinite(Number(seconds)) || Number(seconds) <= 0 || Number(seconds) > 3600))
      throw new Error("seconds must be between 1 and 3600");
    return {
      kind: "submit",
      model: ctx.model,
      action: hasInputReferenceFile || req.input_reference || req.image ? "image_to_video" : "text_to_video",
      requestBody: Object.assign({}, req, { model: ctx.model }),
    };
  },
  render: function (ctx, task) {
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
  },
};

for (const protocolName of ["openai_video", "openai_responses"]) {
  const decode = protocols[protocolName].decodeRequest;
  protocols[protocolName].decodeRequest = function(ctx) {
    const intent = decode(ctx);
    intent.requestBody = normalized(intent.requestBody, ctx.upstreamModel || intent.model);
    return intent;
  };
}
