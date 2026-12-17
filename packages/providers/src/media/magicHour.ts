const rules = [{ type: "input", field: "apiKey", title: "API Key", value: "", props: { type: "password", autocomplete: "off" } }] as const;
type HourContext = ProviderContext<{ apiKey: string }>;

export async function requestHourJson<T>(send: typeof fetch, key: string, path: string, signal: AbortSignal, body?: unknown, idempotencyKey?: string): Promise<T> {
  if (!key.trim()) throw new Error("管理员尚未配置 Magic Hour 密钥");
  const response = await send(`https://api.magichour.ai/v1/${path}`, { method: body === undefined ? "GET" : "POST", redirect: "error", signal,
    headers: { Authorization: `Bearer ${key.trim()}`, "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`Magic Hour 请求失败（HTTP ${response.status}）`);
  return response.json() as Promise<T>;
}
export async function uploadHourAsset(send: typeof fetch, key: string, input: MediaInput, signal: AbortSignal) {
  const extension = ({ "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as Record<string, string>)[input.mimeType ?? ""];
  if (!extension || input.type === "url") throw new Error("素材必须是项目中的 MP4、MOV、WebM 视频或 PNG、JPEG、WebP 图片");
  const { items } = await requestHourJson<{ items: { upload_url: string; file_path: string }[] }>(send, key, "files/upload-urls", signal, { items: [{ type: input.mimeType.startsWith("video/") ? "video" : "image", extension }] });
  const item = items?.[0];
  if (!item?.file_path || !item.upload_url?.startsWith("https://")) throw new Error("未取得有效的私有上传地址");
  const bytes = input.type === "base64" ? Buffer.from(input.data, "base64") : Buffer.from(input.data);
  const put = await send(item.upload_url, { method: "PUT", redirect: "error", body: bytes, signal });
  if (!put.ok) throw new Error(`素材上传失败（HTTP ${put.status}）`);
  return item.file_path;
}
async function pollResult(ctx: HourContext, id: string): Promise<MediaAsset[]> {
  const deadline = AbortSignal.timeout(15 * 60_000);
  const signal = ctx.signal ? AbortSignal.any([deadline, ctx.signal]) : deadline;
  for (;;) {
    const data = await requestHourJson<{ status: string; downloads?: { url: string }[] }>(ctx.tool.fetch, ctx.config.apiKey, `video-projects/${encodeURIComponent(id)}`, signal);
    if (data.status === "complete") {
      const url = data.downloads?.[0]?.url;
      if (!url?.startsWith("https://")) throw new Error("成片下载地址暂不可用，请复查原任务");
      return [{ mediaType: "video", type: "url", url, mimeType: "video/mp4" }];
    }
    if (["error", "canceled"].includes(data.status)) throw Object.assign(new Error("供应商报告换脸失败或已取消"), { code: "MEDIA_TASK_FAILED" });
    if (!["queued", "rendering"].includes(data.status)) throw new Error("未知的换脸任务状态，请复查原任务");
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
}
export default {
  id: "magicHour", label: "Magic Hour", version: "1.0.0", rules,
  readme: "视频复刻中的指定人物换脸。原片先做人脸检测，用户确认人物映射后才提交替换；不支持通用文生视频。",
  models: [{ id: "individualFaceSwap", label: "指定人物换脸", type: "video", mode: [["videoReference:1", "imageReference:5"]] }],
  async getPrice(request: ProviderPriceRequest) {
    if (request.type !== "video" || !request.duration) return null;
    const data = await requestHourJson<{ estimated_credits: number }>(this.tool.fetch, this.config.apiKey, `estimate/video?tool=face-swap&start_seconds=0&end_seconds=${request.duration}`, this.signal ?? AbortSignal.timeout(10000));
    if (!Number.isSafeInteger(data.estimated_credits) || data.estimated_credits < 0) throw new Error("无法确认供应商报价");
    return { price: `${data.estimated_credits} credits`, tips: "预估值，以最终渲染帧数结算。" };
  },
  async generateVideo(request: VideoRequest) {
    const faces = request.other?.originalFaces, video = request.other?.originalVideo;
    const images = request.images ?? [];
    const submissionKey = request.other?.submissionKey;
    if (typeof submissionKey !== "string" || !/^[a-f0-9]{64}$/.test(submissionKey) || request.model !== "individualFaceSwap" || typeof video !== "string" || !Array.isArray(faces) || !faces.length || faces.length > 5 || faces.length !== images.length || new Set(faces).size !== faces.length || !faces.every(face => typeof face === "string" && face) || !request.duration || request.duration > 180) throw new Error("请从视频复刻中检测并选择要替换的人物");
    const signal = this.signal ?? AbortSignal.timeout(15 * 60_000);
    const mappings = [];
    for (const [i, image] of images.entries()) mappings.push({ original_face: faces[i], new_face: await uploadHourAsset(this.tool.fetch, this.config.apiKey, image, signal) });
    const data = await requestHourJson<{ id: string }>(this.tool.fetch, this.config.apiKey, "face-swap", signal, { start_seconds: 0, end_seconds: request.duration, assets: { video_source: "file", video_file_path: video, face_swap_mode: "individual-faces", face_mappings: mappings } }, submissionKey);
    if (!data.id) throw new Error("未收到上游任务编号，请勿重复提交");
    await this.saveTaskData?.({ projectId: data.id });
    return pollResult(this, data.id);
  },
  async resumeTask(data: ProviderTaskData) {
    if (typeof data.projectId !== "string" || !data.projectId) throw new Error("缺少原换脸任务编号");
    return pollResult(this, data.projectId);
  },
} satisfies ProviderDefinition<typeof rules>;
