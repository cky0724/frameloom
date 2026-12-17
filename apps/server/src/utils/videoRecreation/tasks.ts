import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { openDatabase } from "@toonflow/multi-tenant-db";
import type { AdminDatabase } from "@toonflow/multi-tenant-db";
import type { AuthIdentity } from "@toonflow/multi-tenant-auth";
import { z } from "zod";
import conf from "@/utils/conf";
import { isEnabled } from "@/utils/multiTenant/mode";

const relativePath = z.string().min(1).max(4096).refine(value => !/^[\\/]|[:\u0000-\u001f]/.test(value)
  && value.split(/[\\/]/).every(part => part && part !== "." && part !== ".."));
const referenceMode = z.custom<`${"image" | "video" | "audio"}Reference:${number}`>(value => typeof value === "string"
  && /^(image|video|audio)Reference:(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-6])$/.test(value));
const fileSchema = z.strictObject({ path: relativePath, mimeType: z.string().min(1).max(128), size: z.number().int().positive().max(100 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const attemptSchema = z.strictObject({ taskId: z.uuid(), state: z.enum(["submitting", "running", "cancelling", "interrupted", "succeeded", "failed", "cancelled", "superseded"]), requestHash: z.string().regex(/^[a-f0-9]{64}$/), error: z.string().max(4000), output: fileSchema.optional() });
const visionAttemptSchema = z.strictObject({ taskId: z.uuid(), state: z.enum(["submitting", "running", "interrupted", "succeeded", "failed"]), model: z.strictObject({ providerId: z.string().min(1).max(96), modelId: z.string().min(1).max(256) }), frameSha256: z.string().regex(/^[a-f0-9]{64}$/), requestHash: z.string().regex(/^[a-f0-9]{64}$/), startedAt: z.number().finite().nonnegative(), error: z.string().max(4000), suggestion: z.string().max(6000).optional() });
const sceneSchema = z.strictObject({
  id: z.uuid(), index: z.number().int().min(1), sourceStart: z.number().finite().min(0).max(180), sourceEnd: z.number().finite().min(0).max(180),
  targetDuration: z.number().finite().min(5).max(600), keyframePath: relativePath, keyframeSize: z.number().int().positive().max(20 * 1024 * 1024),
  keyframeSha256: z.string().regex(/^[a-f0-9]{64}$/), vision: z.strictObject({ model: z.strictObject({ providerId: z.string().min(1).max(96), modelId: z.string().min(1).max(256) }), frameSha256: z.string().regex(/^[a-f0-9]{64}$/), analyzedAt: z.number().finite().nonnegative() }).optional(),
  visionAttempt: visionAttemptSchema.optional(), description: z.string().max(6000), dialogue: z.string().max(2000),
  camera: z.string().max(1000), prompt: z.string().max(10000), attempts: z.array(attemptSchema).max(20),
});
const snapshotSchema = z.strictObject({
  toonflowVideoRecreation: z.literal(true), version: z.literal(1), id: z.uuid(), name: z.string().trim().min(1).max(120),
  source: z.strictObject({ path: relativePath, sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().positive().max(100 * 1024 * 1024),
    duration: z.number().finite().positive().max(180).optional(), width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
    hasAudio: z.boolean().optional(), frameRate: z.number().positive().max(1000).optional(), streamIndex: z.number().int().nonnegative().optional(), offset: z.number().finite().nonnegative().optional() }),
  language: z.string().max(120), reference: fileSchema.extend({ mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]) }).optional(),
  theme: z.string().max(4000), style: z.string().max(2000), ratio: z.enum(["9:16", "16:9", "1:1"]),
  model: z.strictObject({ providerId: z.string().min(1).max(96), modelId: z.string().min(1).max(256) }).optional(), resolution: z.string().max(64),
  mode: z.union([z.enum(["text", "singleImage", "endFrameOptional", "startFrameOptional"]), z.array(referenceMode).min(1).max(3)]).optional(),
  generateAudio: z.boolean(), scenes: z.array(sceneSchema),
  state: z.enum(["ready", "analyzing", "analyzed", "generating", "interrupted", "failed", "cancelled", "handoff", "complete"]),
  analysisError: z.string().max(4000).optional(), analysisRevision: z.number().int().nonnegative(), handedOff: z.boolean(),
  createdAt: z.number().finite().nonnegative(), updatedAt: z.number().finite().nonnegative(),
}).superRefine((snapshot, context) => {
  const sceneIds = new Set<string>();
  const taskIds = new Set<string>();
  for (const [index, scene] of snapshot.scenes.entries()) {
    if (sceneIds.has(scene.id) || scene.index !== index + 1 || scene.sourceEnd <= scene.sourceStart || scene.sourceEnd > (snapshot.source.duration ?? 180)) {
      context.addIssue({ code: "custom", message: "复刻镜头顺序或时间范围无效", path: ["scenes", index] });
    }
    sceneIds.add(scene.id);
    for (const attempt of scene.attempts) {
      if (taskIds.has(attempt.taskId)) context.addIssue({ code: "custom", message: "媒体任务编号重复", path: ["scenes", index, "attempts"] });
      taskIds.add(attempt.taskId);
    }
  }
  const timeline = [...snapshot.scenes].sort((left, right) => left.sourceStart - right.sourceStart);
  if (timeline.length && (!snapshot.source.duration || timeline[0]!.sourceStart !== 0 || timeline.at(-1)!.sourceEnd !== snapshot.source.duration
    || timeline.some((scene, index) => index > 0 && timeline[index - 1]!.sourceEnd !== scene.sourceStart))) {
    context.addIssue({ code: "custom", message: "复刻分镜必须覆盖完整源时间线，且无重叠或缺口", path: ["scenes"] });
  }
});
const inputSchema = z.strictObject({ directory: z.string().min(1).max(4096), taskId: z.uuid(), expectedRevision: z.number().int().nonnegative(), snapshot: snapshotSchema });
const listSchema = z.strictObject({ directory: z.string().min(1).max(4096) });
const analysisSchema = z.strictObject({ directory: z.string().min(1).max(4096), taskId: z.uuid(), sceneId: z.uuid(), attemptId: z.uuid(), model: z.strictObject({ providerId: z.string().min(1).max(96), modelId: z.string().min(1).max(256) }) });
let database: Promise<AdminDatabase> | undefined;
const activeVisionAttempts = new Set<string>();

function invalid(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
function workspaceKey(directory: string) { return hash(process.platform === "win32" ? directory.toLowerCase() : directory); }
function taskOwner(owner?: AuthIdentity) {
  if (isEnabled() && !owner) invalid("请先登录 Toonflow", 401);
  return owner?.id ?? "local";
}
async function storage() {
  if (!database) database = (async () => {
    const db = await openDatabase(dirname(conf.path), true);
    if (!db) invalid("视频复刻任务数据库不可用", 503);
    await db.initializeVideoRecreationTasks();
    return db;
  })().catch(error => { database = undefined; throw error; });
  return database;
}

export const schemas = { input: inputSchema, list: listSchema, analysis: analysisSchema };

export async function save(directory: string, owner: AuthIdentity | undefined, input: z.infer<typeof inputSchema>) {
  const { taskId, expectedRevision, snapshot } = inputSchema.parse(input);
  if (snapshot.id !== taskId) invalid("任务编号不匹配");
  const serialized = JSON.stringify(snapshot);
  if (Buffer.byteLength(serialized, "utf8") > 2 * 1024 * 1024) invalid("视频复刻任务快照超过 2 MiB", 413);
  const db = await storage();
  const existing = await db.getVideoRecreationTask(taskId);
  const id = taskOwner(owner);
  const scope = workspaceKey(directory);
  if (existing && (existing.ownerId !== id || existing.workspaceKey !== scope)) invalid("视频复刻任务归属或项目不匹配", 403);
  const record = { taskId, ownerId: id, workspaceKey: scope, state: snapshot.state, record: {
    snapshot, sourceHash: snapshot.source.sha256, requestHash: hash(serialized), stage: snapshot.state,
    attempt: snapshot.scenes.reduce((count, scene) => count + scene.attempts.length, 0), updatedAt: snapshot.updatedAt,
  }, revision: expectedRevision + 1, createdAt: existing?.createdAt ?? snapshot.createdAt };
  if (!await db.writeVideoRecreationTask(record, expectedRevision)) invalid("视频复刻任务已被其他页面修改；当前修改已保留，请重新读取后合并", 409);
  return { revision: expectedRevision + 1 };
}

export async function list(directory: string, owner?: AuthIdentity) {
  const db = await storage();
  const rows = await db.listVideoRecreationTasks({ ownerId: taskOwner(owner), workspaceKey: workspaceKey(directory), limit: 1000 });
  const values = [];
  for (const row of rows) {
    const snapshot = snapshotSchema.parse(row.record.snapshot);
    let changed = false;
    for (const scene of snapshot.scenes) {
      const attempt = scene.visionAttempt;
      if (!attempt || !["submitting", "running"].includes(attempt.state) || activeVisionAttempts.has(attempt.taskId)
        || Date.now() - attempt.startedAt < 30000) continue;
      attempt.state = "interrupted";
      attempt.error = "画面分析进程已中断；不会自动重提。可明确再次发起分析。";
      changed = true;
    }
    if (changed) {
      snapshot.updatedAt = Date.now();
      const nextRevision = row.revision + 1;
      const serialized = JSON.stringify(snapshot);
      const record = { ...row, state: snapshot.state, record: { ...row.record, snapshot, requestHash: hash(serialized), updatedAt: snapshot.updatedAt }, revision: nextRevision };
      if (!await db.writeVideoRecreationTask(record, row.revision)) invalid("视频复刻任务正在其他页面更新，请重新读取", 409);
      values.push({ snapshot, revision: nextRevision });
    } else values.push({ snapshot, revision: row.revision });
  }
  return values
    .sort((left, right) => right.snapshot.updatedAt - left.snapshot.updatedAt);
}

export async function get(directory: string, owner: AuthIdentity | undefined, taskId: string) {
  const row = await (await storage()).getVideoRecreationTask(z.uuid().parse(taskId));
  if (!row) invalid("视频复刻任务不存在", 404);
  if (row.ownerId !== taskOwner(owner) || row.workspaceKey !== workspaceKey(directory)) invalid("视频复刻任务归属或项目不匹配", 403);
  return { snapshot: snapshotSchema.parse(row.record.snapshot), revision: row.revision };
}

export async function updateVisionAttempt(directory: string, owner: AuthIdentity | undefined, taskId: string, sceneId: string, attemptId: string,
  update: { state: "running" | "interrupted" | "succeeded" | "failed"; error: string; suggestion?: string }) {
  const db = await storage();
  const checkedTaskId = z.uuid().parse(taskId);
  const checkedSceneId = z.uuid().parse(sceneId);
  const checkedAttemptId = z.uuid().parse(attemptId);
  for (let retry = 0; retry < 3; retry++) {
    const row = await db.getVideoRecreationTask(checkedTaskId);
    if (!row) invalid("视频复刻任务不存在", 404);
    if (row.ownerId !== taskOwner(owner) || row.workspaceKey !== workspaceKey(directory)) invalid("视频复刻任务归属或项目不匹配", 403);
    const snapshot = snapshotSchema.parse(row.record.snapshot);
    const scene = snapshot.scenes.find(item => item.id === checkedSceneId);
    const attempt = scene?.visionAttempt;
    if (!scene || !attempt || attempt.taskId !== checkedAttemptId) invalid("画面分析任务记录不存在", 404);
    if (update.state === "running" ? attempt.state !== "submitting" : attempt.state !== "running") invalid("画面分析任务状态已变化，请重新读取", 409);
    attempt.state = update.state;
    attempt.error = update.error.slice(0, 4000);
    if (update.suggestion === undefined) delete attempt.suggestion;
    else attempt.suggestion = z.string().trim().min(1).max(6000).parse(update.suggestion);
    snapshot.updatedAt = Date.now();
    const serialized = JSON.stringify(snapshot);
    const nextRevision = row.revision + 1;
    const record = { ...row, state: snapshot.state, record: { ...row.record, snapshot, requestHash: hash(serialized), updatedAt: snapshot.updatedAt }, revision: nextRevision };
    if (await db.writeVideoRecreationTask(record, row.revision)) {
      if (update.state === "running") activeVisionAttempts.add(attempt.taskId);
      else activeVisionAttempts.delete(attempt.taskId);
      return { snapshot, revision: nextRevision };
    }
  }
  invalid("视频复刻任务正在其他页面更新，分析结果未能合并；请重新读取后核对", 409);
}

export function forgetVisionAttempt(attemptId: string) { activeVisionAttempts.delete(attemptId); }
