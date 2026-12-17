import { storageSchema, putObject, signedUrl } from "@/utils/assets/cosStorage";
import { isEnabled } from "@/utils/multiTenant/mode";
import { createHash, randomUUID } from "node:crypto";

export const referenceStorageSchema = storageSchema;

export async function uploadReference(input: MediaInput, configuration: unknown, directory: string | undefined, _fetcher: typeof fetch, signal?: AbortSignal) {
  const config = referenceStorageSchema.parse(configuration);
  if (input.type === "url") throw new Error("平台素材上传仅接收已授权工作区读取的媒体内容");
  const extensions: Record<string, string> = {
    "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
    "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
    "audio/mpeg": "mp3", "audio/wav": "wav", "audio/mp4": "m4a", "audio/aac": "aac", "audio/ogg": "ogg",
  };
  const mimeType = input.mimeType.split(";")[0]!.trim().toLowerCase();
  const extension = extensions[mimeType];
  if (!extension) throw new Error("参考素材的格式不受对象存储适配器支持");
  const bytes = input.type === "binary" ? Buffer.from(input.data) : Buffer.from(input.data.replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length || bytes.length > 100 * 1024 * 1024) throw new Error("参考素材须为不超过 100 MB 的媒体文件");
  if (!directory) throw new Error("参考素材上传需要已授权的工作区");
  if (isEnabled()) {
    const { uploadCloudReference } = await import("@/utils/assets/cloudLibrary");
    return uploadCloudReference(bytes, mimeType, extension, signal);
  }
  const workspace = createHash("sha256").update(directory).digest("hex").slice(0, 24);
  const key = `${config.prefix}${workspace}/${randomUUID()}.${extension}`;
  await putObject(config, key, bytes, mimeType, signal);
  return signedUrl(config, "GET", key, config.expiresIn);
}
