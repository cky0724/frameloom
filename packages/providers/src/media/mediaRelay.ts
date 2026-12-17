// ACT: 供应商 VM 禁止 import；配置脚本把已核实的静态目录注入此自包含适配器。
type RelayModel = ProviderModel & {
  apiModel: string;
  service: "aigas" | "aiComing";
  profile: "image" | "video" | "fixedVideo";
  resolution?: string;
  size?: string;
  asyncImage?: boolean;
  imageSizeField?: "size" | "image_size";
  imageReferenceField?: "image" | "image_urls";
  disabledReason?: string;
};

type RelayTask = {
  phase: "submitting" | "polling";
  requestId: string;
  taskId: string;
  mediaType: "image" | "video";
  service: "aigas" | "aiComing";
  model: string;
  queryPath: string;
  createdAt: number;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function baseUrl(service: RelayModel["service"]) {
  return service === "aigas" ? "https://www.aigasapi.com/v1" : "https://api.aicoming.top/v1";
}

function headers(context: ProviderContext) {
  const key = context.config.apiKey;
  if (typeof key !== "string" || !key.trim()) throw new Error("请先配置供应商 API Key");
  return { Authorization: `Bearer ${key.trim()}`, "Content-Type": "application/json" };
}

function modelFor(context: ProviderContext, id: string) {
  const model = (context as ProviderContext & { models: RelayModel[] }).models.find(item => item.id === id);
  if (!model) throw new Error("供应商未配置该模型档位");
  if (model.disabledReason) throw new Error(`该模型暂未上架：${model.disabledReason}`);
  return model;
}

function videoPrompt(request: VideoRequest & { referenceOrder?: ({ type: "image" | "video" | "audio"; index: number } | { type: "firstFrame" | "lastFrame" | "text" })[] }) {
  return request.prompt.replace(/\{\{ref (\d+)\}\}/g, (marker, index: string) => {
    const reference = request.referenceOrder?.[Number(index) - 1];
    if (!reference) throw new Error(`引用标记 ${marker} 缺少素材映射`);
    if (reference.type === "firstFrame") return "首帧";
    if (reference.type === "lastFrame") return "尾帧";
    if (reference.type === "text") return `参考${index}`;
    if (!("index" in reference)) throw new Error("参考素材映射无效");
    return `${{ image: "图片", video: "视频", audio: "音频" }[reference.type]}${reference.index + 1}`;
  });
}

function publicUrl(input: MediaInput) {
  if (input.type !== "url") throw new Error("参考素材需要公网地址，请先配置平台素材存储");
  const url = new URL(input.url);
  if (url.protocol !== "https:" || url.username || url.password || url.hash
    || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[|::)/i.test(url.hostname)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(url.hostname)) throw new Error("参考素材须为不含登录凭据的公网 HTTPS 地址");
  return url.href;
}

function assets(value: unknown, mediaType: RelayTask["mediaType"]): MediaAsset[] {
  const root = record(value);
  const data = record(root.data);
  const result = record(root.result ?? data.result);
  const metadata = record(root.metadata ?? data.metadata);
  const candidates: unknown[] = [];
  for (const node of [root, data, result, metadata]) {
    if (mediaType === "video") candidates.push(node.video_url, node.output_url, node.url);
    else if (typeof node.result_url === "string") candidates.push(node.result_url);
    for (const key of ["data", "images", "videos", "output", "outputs"]) {
      if (Array.isArray(node[key])) candidates.push(...node[key] as unknown[]);
    }
  }
  if (mediaType === "video") candidates.push(result.url, data.url, root.url);
  const found: MediaAsset[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const item = record(candidate);
    const urls = Array.isArray(item.url) ? item.url : [typeof candidate === "string" ? candidate : item.url ?? item.video_url ?? item.image_url];
    for (const value of urls) {
      if (typeof value !== "string" || !/^https:\/\//i.test(value) || seen.has(value)) continue;
      const url = new URL(value);
      if (url.username || url.password) throw new Error("供应商结果地址包含凭据，已停止下载");
      seen.add(value);
      found.push({ mediaType, type: "url", url: value });
    }
    if (mediaType === "image" && typeof item.b64_json === "string" && item.b64_json && !seen.has(item.b64_json)) {
      seen.add(item.b64_json);
      found.push({ mediaType, type: "base64", data: item.b64_json, mimeType: "image/png" });
    }
  }
  return found;
}

function delay(signal: AbortSignal | undefined) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, 3000);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function failed(context: ProviderContext, value: unknown) {
  const root = record(value);
  const data = record(root.data);
  const state = String(data.status ?? data.state ?? root.status ?? root.state ?? "").toLowerCase();
  if (["failed", "failure", "error", "rejected", "cancelled", "canceled", "expired"].includes(state)) {
    throw Object.assign(new Error(context.tool.errorMessage(value) || "上游生成任务失败"), { code: "MEDIA_TASK_FAILED" });
  }
  return state;
}

async function poll(context: ProviderContext, task: RelayTask): Promise<MediaAsset[]> {
  if (task.phase !== "polling" || !task.taskId) {
    throw new Error(`提交结果尚未确认，请凭请求编号 ${task.requestId} 向供应商核对，不能重新提交收费任务`);
  }
  // ACT: 每次恢复最多查询一小时；超时保留原任务与预占，下次只读恢复。
  const deadline = Date.now() + 60 * 60 * 1000;
  while (Date.now() < deadline) {
    context.signal?.throwIfAborted();
    const response = await context.tool.fetch(`${baseUrl(task.service)}${task.queryPath}/${encodeURIComponent(task.taskId)}`, {
      headers: headers(context), signal: context.signal, redirect: "error",
    });
    if (!response.ok) throw new Error(`查询原任务失败：HTTP ${response.status}，请稍后恢复查询`);
    const value: unknown = await response.json();
    const state = failed(context, value);
    const result = assets(value, task.mediaType);
    if (result.length && ["completed", "succeeded", "success", "done"].includes(state)) return result;
    if (["completed", "succeeded", "success", "done"].includes(state)) {
      throw new Error("上游任务已完成但未返回媒体地址，请保留任务并联系供应商核对");
    }
    await delay(context.signal);
  }
  throw new Error("原任务查询超时，可稍后恢复查询；不会重新提交生成");
}

async function submit(context: ProviderContext, model: RelayModel, mediaType: RelayTask["mediaType"], body: Record<string, unknown>) {
  if (!context.saveTaskData) throw new Error("该供应商需要持久任务入口，不能在无恢复记录的调试入口提交");
  const requestId = `relay${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  const queryPath = mediaType === "image" ? "/images/generations" : "/videos";
  const task: RelayTask = { phase: "submitting", requestId, taskId: "", mediaType, service: model.service,
    model: model.apiModel, queryPath, createdAt: Date.now() };
  const requestHeaders = headers(context);
  if (model.service === "aigas") body.out_task_id = requestId;
  else Object.assign(requestHeaders, { "Idempotency-Key": requestId });
  await context.saveTaskData(task);
  const path = mediaType === "image" && model.service === "aigas" ? `${queryPath}/async` : queryPath;
  const response = await context.tool.fetch(`${baseUrl(model.service)}${path}`, {
    method: "POST", headers: requestHeaders, body: JSON.stringify(body), signal: context.signal, redirect: "error",
  });
  if (!response.ok) {
    const detail = context.tool.errorMessage(await response.text());
    throw new Error(`提交响应为 HTTP ${response.status}${detail ? `：${detail}` : ""}；请先核对原请求，勿重复生成`);
  }
  const value: unknown = await response.json();
  const root = record(value);
  const data = Array.isArray(root.data) ? record(root.data[0]) : record(root.data);
  const taskId = root.task_id ?? root.id ?? data.task_id ?? data.id;
  if (typeof taskId === "string" && taskId) {
    task.taskId = taskId;
    task.phase = "polling";
    await context.saveTaskData(task);
  }
  const state = failed(context, value);
  const result = assets(value, mediaType);
  if (result.length && (!task.taskId && !state || ["completed", "succeeded", "success", "done"].includes(state))) return result;
  if (!task.taskId) throw new Error(`上游没有返回任务编号，请凭请求编号 ${requestId} 核对，不能自动重投`);
  return poll(context, task);
}

export default {
  id: "mediaRelay",
  label: "媒体接口适配器",
  version: "1.1.0",
  readme: "通过平台配置脚本安装 AIGAS、AIGAS Seedance 和 AIComing。密钥分别保存在后端加密配置，模型档位使用审核后的静态目录。",
  rules: [{ type: "input", field: "apiKey", title: "API Key", value: "", props: { type: "password", showPassword: true, autocomplete: "off" } }],
  models: [] as RelayModel[],
  async generateImage(request) {
    const model = modelFor(this, request.model);
    if (model.type !== "image" || (request.n ?? 1) !== 1) throw new Error("此档位每次仅生成一张图片");
    if (model.size && request.size && request.size.toLowerCase() !== model.size.toLowerCase()) throw new Error("图片尺寸与所选价格档位不一致");
    if (request.size && !model.imageSizes?.some(size => size.toLowerCase() === request.size!.toLowerCase())) throw new Error("图片尺寸不在模型支持的范围内");
    if (request.ratio && !model.imageRatios?.includes(request.ratio)) throw new Error("图片比例不在模型支持的范围内");
    const body: Record<string, unknown> = { model: model.apiModel, prompt: request.prompt, n: 1,
      response_format: model.service === "aigas" && model.apiModel.startsWith("gpt-image") ? "b64_json" : "url" };
    if (model.service === "aiComing") {
      body.return_url = true;
      // ACT: 按审核目录决定首次提交方式；能力变化时明确报错，不自动重投收费请求。
      if (model.asyncImage === true) body.async = true;
    }
    const size = model.size ?? request.size ?? model.imageSizes?.[0];
    if (size && size !== "default") {
      const pixels: Record<string, Record<string, string>> = {
        "1K": { "1:1": "1024x1024", "16:9": "1792x1024", "9:16": "1024x1792" },
        "2K": { "1:1": "2048x2048", "16:9": "2560x1440", "9:16": "1440x2560" },
        "4K": { "1:1": "2880x2880", "16:9": "3840x2160", "9:16": "2160x3840" },
      };
      const pixelSize = pixels[size.toUpperCase()]?.[request.ratio ?? "1:1"];
      if (model.service === "aigas" || model.apiModel.startsWith("gpt-image")) {
        if (!pixelSize) throw new Error("该图片档位尚未配置此比例的像素尺寸");
        body.size = pixelSize;
      } else body[model.imageSizeField ?? "size"] = size;
    }
    if (model.service === "aiComing" && model.apiModel.startsWith("midjourney-")) {
      body.size = ({ "1:1": "1024x1024", "16:9": "1792x1024", "9:16": "1024x1792" } as Record<string, string>)[request.ratio ?? "1:1"];
    }
    if (request.ratio) body.aspect_ratio = request.ratio;
    if (request.images?.length) body[model.service === "aigas" ? "images" : model.imageReferenceField ?? "image"] = request.images.map(publicUrl);
    return submit(this, model, "image", body);
  },
  async generateVideo(request) {
    const model = modelFor(this, request.model);
    if (model.type !== "video" || !Number.isInteger(request.duration) || request.duration! < 5
      || !model.durationResolutionMap?.some(item => item.duration.includes(request.duration!))) throw new Error("视频时长不在模型允许的范围内，且不得少于 5 秒");
    if (model.resolution && request.resolution && request.resolution !== model.resolution) throw new Error("分辨率与所选价格档位不一致");
    if (request.ratio && !model.imageRatios?.includes(request.ratio)) throw new Error("视频比例不在模型支持的范围内");
    if (request.lastFrame && !request.firstFrame) throw new Error("尾帧必须与首帧一起提交");
    const body: Record<string, unknown> = { model: model.apiModel, prompt: videoPrompt(request) };
    if (model.profile !== "fixedVideo") {
      body[model.service === "aigas" ? "duration" : "seconds"] = request.duration;
      if (model.resolution && model.resolution !== "default") body.resolution = model.resolution;
    }
    if (request.ratio) body[model.service === "aigas" ? "aspect_ratio" : "ratio"] = request.ratio;
    if (model.service === "aigas" && model.audio === undefined) {
      if (request.generateAudio) throw new Error("当前型号未声明生成声音的能力，不能要求生成声音");
    } else if (request.generateAudio !== undefined) body.audio = request.generateAudio;
    if (request.watermark !== undefined) body.watermark = request.watermark;
    const references = [
      ...(request.images ?? []).map(input => ({ media_type: "image", url: publicUrl(input) })),
      ...(request.videos ?? []).map(input => ({ media_type: "video", url: publicUrl(input) })),
      ...(request.audios ?? []).map(input => ({ media_type: "audio", url: publicUrl(input) })),
    ];
    if (model.service === "aigas") {
      body.references = [
        ...references.map(item => ({ type: item.media_type, url: item.url, role: "reference" })),
        ...(request.firstFrame ? [{ type: "image", url: publicUrl(request.firstFrame), role: "first_frame" }] : []),
        ...(request.lastFrame ? [{ type: "image", url: publicUrl(request.lastFrame), role: "last_frame" }] : []),
      ];
      if (!(body.references as unknown[]).length) delete body.references;
    } else if (model.profile === "fixedVideo") {
      if (references.some(item => item.media_type !== "image") || request.lastFrame) throw new Error("此固定规格型号只支持参考图片");
      const images = [...references.map(item => item.url), ...(request.firstFrame ? [publicUrl(request.firstFrame)] : [])];
      if (![0, 1, 3].includes(images.length)) throw new Error("此型号参考图片数量仅支持 0、1 或 3 张");
      if (images.length) body.image_urls = images;
      if (request.ratio) { body.aspect_ratio = request.ratio; delete body.ratio; }
    } else {
      if (references.length && (request.firstFrame || request.lastFrame)) throw new Error("参考媒体与首尾帧不能同时提交");
      const multiReference = model.mode?.some(mode => Array.isArray(mode));
      if (references.length && !multiReference) {
        if (references.length !== 1 || references[0]!.media_type !== "image") throw new Error("此型号只支持一张首帧图片");
        body.image = references[0]!.url;
      } else if (references.length) body.references = references;
      if (request.firstFrame) body.image = publicUrl(request.firstFrame);
      if (request.lastFrame) body.image_tail = publicUrl(request.lastFrame);
    }
    return submit(this, model, "video", body);
  },
  async resumeTask(value) {
    if (!["submitting", "polling"].includes(String(value.phase)) || typeof value.requestId !== "string"
      || typeof value.taskId !== "string" || !["image", "video"].includes(String(value.mediaType))
      || !["aigas", "aiComing"].includes(String(value.service)) || typeof value.model !== "string"
      || value.queryPath !== (value.mediaType === "image" ? "/images/generations" : "/videos")) throw new Error("媒体任务恢复记录无效");
    const models = (this as ProviderContext & { models: RelayModel[] }).models;
    if (!models.some(model => model.apiModel === value.model && model.service === value.service && model.type === value.mediaType)) throw new Error("任务与供应商快照不匹配");
    return poll(this, value as RelayTask);
  },
} satisfies ProviderDefinition;
