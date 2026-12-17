import { createHash, randomUUID } from "node:crypto";
import { dirname, posix } from "node:path";
import { z } from "zod";
import { openDatabase } from "@toonflow/multi-tenant-db";
import conf from "@/utils/conf";
import { currentIdentity } from "@/utils/multiTenant/context";
import { modelGateway } from "@/utils/multiTenant/gateway";
import { putObject, signedUrl, storageSchema } from "./cosStorage";

const quotaBytes = 4 * 1024 * 1024 * 1024;
const retentionDays = 30;
const retentionTime = retentionDays * 24 * 60 * 60 * 1000;
const entrySchema = z.object({
  id: z.string().uuid(), path: z.string(), type: z.enum(["file", "directory"]),
  key: z.string(), bucket: z.string(), region: z.string(), bytes: z.number().int().min(0),
  hash: z.string(), mimeType: z.string(), status: z.enum(["pending", "ready", "removed"]),
  createdAt: z.number().int().min(0), expiresAt: z.number().int().min(0),
});
type CloudEntry = z.infer<typeof entrySchema>;
export type AssetEntry = { name: string; path: string; type: "file" | "directory"; bytes?: number; expiresAt?: number; children?: AssetEntry[] };
let database: ReturnType<typeof openDatabase> | undefined;

function owner() {
  const identity = currentIdentity();
  if (!identity) throw Object.assign(new Error("请先登录素材库"), { status: 401 });
  return identity;
}

async function storage() {
  const { providers } = await modelGateway.getProviders();
  const configurations = providers.filter(provider => provider.kind === "media" && ["aigas", "aigasSd", "aiComing"].includes(provider.id))
    .map(provider => storageSchema.safeParse(provider.config.referenceStorage)).filter(value => value.success).map(value => value.data!);
  const config = configurations[0];
  if (!config) throw Object.assign(new Error("管理员尚未配置 COS 素材库"), { status: 503 });
  if (configurations.some(item => item.bucket !== config.bucket || item.region !== config.region || item.prefix !== config.prefix)) {
    throw Object.assign(new Error("平台素材库配置不一致，请联系管理员"), { status: 503 });
  }
  return config;
}

async function connection() {
  const db = await (database ??= openDatabase(dirname(conf.path))).catch(() => { database = undefined; throw new Error("素材库数据库连接失败"); });
  if (!db) throw Object.assign(new Error("素材库数据库尚未配置"), { status: 503 });
  return db;
}

async function snapshot(ownerId: string) {
  const record = await (await connection()).getAssetLibrary(ownerId);
  return { entries: z.array(entrySchema).parse(record?.entries ?? []), revision: record?.revision ?? 0 };
}

async function update(ownerId: string, mutate: (entries: CloudEntry[]) => void) {
  const db = await connection();
  // ACT: 复用 SQL 快照 CAS，最多重读五次；仅重试元数据更新，不重发 COS 上传。
  // 清单保留到期记录用于追溯，扫描复杂度 O(该账号历史素材数)；大规模部署应迁移到逐对象表及聚合额度。
  for (let attempt = 0; attempt < 5; attempt++) {
    const value = await snapshot(ownerId);
    mutate(value.entries);
    if (await db.writeAssetLibrary(ownerId, value.entries, value.revision)) return;
  }
  throw Object.assign(new Error("素材库正在被其他操作更新，请稍后重试"), { status: 409 });
}

function normalize(path: string) {
  if (!path || path.length > 1024 || path.split("/").some(part => !part || part === "." || part === "..")
    || /[\\:*?"<>|\u0000-\u001f]/.test(path) || path.startsWith("/")) throw Object.assign(new Error("素材路径无效"), { status: 400 });
  return path;
}

function active(entry: CloudEntry, at = Date.now()) {
  return entry.status !== "removed" && (entry.type === "directory" || entry.expiresAt > at);
}

function parentExists(entries: CloudEntry[], path: string) {
  const parent = posix.dirname(path);
  if (parent !== "." && !entries.some(entry => entry.path === parent && entry.type === "directory" && active(entry))) {
    throw Object.assign(new Error("素材文件夹不存在"), { status: 404 });
  }
}

export async function listCloudAssets() {
  const identity = owner();
  const [value, config] = await Promise.all([snapshot(identity.id), storage()]);
  const entries = value.entries.filter(entry => active(entry));
  function tree(parent: string): AssetEntry[] {
    return entries.filter(entry => entry.status === "ready" && posix.dirname(entry.path) === parent)
      .sort((a, b) => a.path.localeCompare(b.path, "zh-CN", { numeric: true })).map(entry => ({
        name: posix.basename(entry.path), path: entry.path, type: entry.type,
        ...(entry.type === "directory" ? { children: tree(entry.path) } : { bytes: entry.bytes, expiresAt: entry.expiresAt }),
      }));
  }
  return { entries: tree("."), storage: { provider: "tencentCos", usedBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    quotaBytes: identity.role === "user" ? quotaBytes : null, retentionDays, automaticDeletion: config.retentionEnabled === true } };
}

async function find(path: string) {
  normalize(path);
  const identity = owner();
  const value = await snapshot(identity.id);
  const entry = value.entries.find(item => item.path === path && item.status === "ready" && active(item));
  if (!entry || entry.type !== "file") throw Object.assign(new Error("素材不存在或已到期，请使用此前下载的本机文件"), { status: 404 });
  const config = await storage();
  if (entry.bucket !== config.bucket || entry.region !== config.region || !entry.key.startsWith(config.prefix)) {
    throw Object.assign(new Error("素材存储位置已变更，请联系管理员"), { status: 409 });
  }
  return { entry, config };
}

export async function fetchCloudAsset(path: string, signal?: AbortSignal, range?: string) {
  const { entry, config } = await find(path);
  const response = await fetch(signedUrl(config, "GET", entry.key), { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000),
    redirect: "error", headers: range ? { Range: range } : undefined })
    .catch(() => { throw Object.assign(new Error("COS 素材读取连接失败，请稍后重试"), { status: 502 }); });
  if (![200, 206, 416].includes(response.status)) {
    await response.body?.cancel();
    throw Object.assign(new Error(response.status === 404 ? "COS 素材已到期或不存在" : `COS 读取失败：HTTP ${response.status}`), { status: response.status === 404 ? 404 : 502 });
  }
  return { response, entry };
}

export async function readCloudAsset(path: string, signal?: AbortSignal) {
  const { response, entry } = await fetchCloudAsset(path, signal);
  const content = Buffer.from(await response.arrayBuffer());
  if (content.length !== entry.bytes || createHash("sha256").update(content).digest("hex") !== entry.hash) throw new Error("COS 素材内容与保存记录不一致");
  return { path: entry.path, content, revision: entry.hash };
}

export async function writeCloudAsset(path: string, content: string | Uint8Array, revision?: string, mimeType = "application/octet-stream", signal?: AbortSignal) {
  normalize(path);
  const identity = owner();
  const config = await storage();
  const bytes = Buffer.from(content);
  if (mimeType === "application/octet-stream") {
    const types: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
      mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", flac: "audio/flac",
      txt: "text/plain", json: "application/json", md: "text/markdown" };
    mimeType = types[posix.extname(path).slice(1).toLowerCase()] ?? mimeType;
  }
  if (bytes.length > 100 * 1024 * 1024) throw Object.assign(new Error("素材文件不能超过 100 MB"), { status: 413 });
  if (revision !== undefined) throw Object.assign(new Error("COS 素材不支持覆盖，请使用新名称另存"), { status: 409 });
  const id = randomUUID();
  const now = Date.now();
  const key = `${config.prefix}${createHash("sha256").update(identity.id).digest("hex").slice(0, 24)}/${id}${posix.extname(path).replace(/[^.a-zA-Z0-9]/g, "").slice(0, 16)}`;
  const entry: CloudEntry = { id, path, type: "file", key, bucket: config.bucket, region: config.region, bytes: bytes.length,
    hash: createHash("sha256").update(bytes).digest("hex"), mimeType, status: "pending", createdAt: now, expiresAt: now + retentionTime };
  signal?.throwIfAborted();
  await update(identity.id, entries => {
    parentExists(entries, path);
    if (entries.some(item => item.path === path && active(item))) throw Object.assign(new Error("素材名称已存在"), { status: 409, code: "EEXIST" });
    if (identity.role === "user" && entries.filter(item => active(item)).reduce((sum, item) => sum + item.bytes, 0) + bytes.length > quotaBytes) {
      throw Object.assign(new Error("素材库容量已达 4 GB，请先下载需要的素材到本机，删除不需要的素材或等待到期释放空间"), { status: 413 });
    }
    entries.push(entry);
  });
  // COS 提交失败或结果未知时保留占用记录；绝不自动重发、回滚删除或允许超额。
  await putObject(config, key, bytes, mimeType, signal);
  await update(identity.id, entries => {
    const saved = entries.find(item => item.id === id);
    if (!saved || saved.status !== "pending") throw new Error("素材上传记录状态冲突");
    saved.status = "ready";
  });
  return { path, revision: entry.hash, expiresAt: entry.expiresAt };
}

export async function uploadCloudReference(content: Buffer, mimeType: string, extension: string, signal?: AbortSignal) {
  const identity = owner();
  const config = await storage();
  const hash = createHash("sha256").update(content).digest("hex");
  let entry = (await snapshot(identity.id)).entries.find(item => item.type === "file" && item.status === "ready"
    && item.hash === hash && item.expiresAt > Date.now() + config.expiresIn * 1000 && item.bucket === config.bucket && item.region === config.region && item.key.startsWith(config.prefix));
  if (!entry) {
    const path = `reference${randomUUID().replaceAll("-", "")}.${extension}`;
    await writeCloudAsset(path, content, undefined, mimeType, signal);
    entry = (await find(path)).entry;
  }
  return signedUrl(config, "GET", entry.key, config.expiresIn);
}

export async function createCloudDirectory(path: string) {
  normalize(path);
  const identity = owner();
  await update(identity.id, entries => {
    parentExists(entries, path);
    if (entries.some(entry => entry.path === path && active(entry))) throw Object.assign(new Error("素材名称已存在"), { status: 409 });
    entries.push({ id: randomUUID(), path, type: "directory", key: "", bucket: "", region: "", bytes: 0, hash: "", mimeType: "", status: "ready", createdAt: Date.now(), expiresAt: 0 });
  });
}

export async function moveCloudAsset(path: string, target: string) {
  normalize(path); normalize(target);
  const identity = owner();
  await update(identity.id, entries => {
    const source = entries.find(entry => entry.path === path && active(entry));
    if (!source) throw Object.assign(new Error("素材不存在"), { status: 404 });
    if (target.startsWith(path + "/")) throw new Error("不能把素材文件夹移动到自身的子目录");
    parentExists(entries, target);
    if (entries.some(entry => entry.path === target && active(entry))) throw Object.assign(new Error("目标名称已存在"), { status: 409 });
    for (const entry of entries) if (active(entry) && (entry.path === path || entry.path.startsWith(path + "/"))) entry.path = target + entry.path.slice(path.length);
  });
}

export async function removeCloudAsset(path: string) {
  normalize(path);
  const identity = owner();
  const source = (await snapshot(identity.id)).entries.find(entry => entry.path === path && active(entry));
  if (!source) throw Object.assign(new Error("素材不存在"), { status: 404 });
  // 用户在界面确认删除时调用；到期删除交给已获授权的 COS 生命周期，不在服务启动时扫描删除。
  if (source.type === "file") {
    const config = await storage();
    if (source.bucket !== config.bucket || source.region !== config.region) throw new Error("素材存储位置已变更");
    const response = await fetch(signedUrl(config, "DELETE", source.key), { method: "DELETE", redirect: "error", signal: AbortSignal.timeout(30000) })
      .catch(() => { throw Object.assign(new Error("COS 删除连接中断，结果未知，请刷新素材库确认"), { status: 502 }); });
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) throw new Error(`COS 删除失败：HTTP ${response.status}`);
  }
  await update(identity.id, entries => {
    if (source.type === "directory" && entries.some(entry => entry.path.startsWith(path + "/") && active(entry))) throw new Error("只能删除空文件夹");
    const current = entries.find(entry => entry.id === source.id);
    if (current) current.status = "removed";
  });
}
