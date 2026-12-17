import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { lstat, readFile, realpath, writeAtomic } from "@toonflow/file";
import { openDatabase } from "@toonflow/multi-tenant-db";
import type { AdminDatabase } from "@toonflow/multi-tenant-db";
import type { AuthIdentity } from "@toonflow/multi-tenant-auth";
import type { RenderEpisode } from "@toonflow/ffmpeg/episode";
import type { MediaGenerationRequest } from "@toonflow/tools-scaffold/runtime";
import { z } from "zod";
import conf from "@/utils/conf";
import { episodeSchema } from "@/utils/episodeRender/input";
import * as episodeRender from "@/utils/episodeRender";
import * as mediaTasks from "@/utils/media/tasks";
import { readPriceReference } from "@/utils/media/priceReference";
import { isWithin, lockWorkspaceFiles, resolveWorkspacePath } from "@/utils/workspace/files";
import { isEnabled } from "@/utils/multiTenant/mode";
import { runWithIdentity } from "@/utils/multiTenant/context";

const maxRunSize = 4 * 1024 * 1024;
const maxCanvasSize = 2 * 1024 * 1024;
const activeStates = new Set(["queued", "running", "cancelling"]);
const pending = new Map<string, true>();
const operations = new Map<string, Promise<void>>();
const workers = new Map<string, AbortController>();
const instanceId = randomUUID();
const leaseDuration = 90000;
const maxPendingTasks = 50;
const userPendingTasks = 3;
const maxTaskAttempts = 100;
let database: Promise<AdminDatabase> | undefined;
let runtimeStarting: Promise<void> | undefined;
let started = false;
let draining = false;

const pathSchema = z.string().min(1).max(4096).refine(value => !/^[\\/]|[:\u0000-\u001f]/.test(value)
  && value.split(/[\\/]/).every(part => part && part !== "." && part !== ".."));
const modelSchema = z.strictObject({ providerId: z.string().min(1).max(96), modelId: z.string().min(1).max(256) });
const videoModeSchema = z.union([z.string().min(1).max(512), z.array(z.string().min(1).max(128)).min(1).max(3)]);
const configSchema = z.object({
  name: z.string().trim().min(1).max(120), script: z.string().trim().min(1).max(30000), style: z.string().max(2000),
  shotCount: z.number().int().min(1), duration: z.number().finite().min(5).max(600), ratio: z.enum(["9:16", "16:9", "1:1"]),
  imageSize: z.string().min(1).max(64), resolution: z.string().min(1).max(64),
  textModel: modelSchema, imageModel: modelSchema, videoModel: modelSchema, mode: videoModeSchema,
  imageOther: z.record(z.string(), z.json()), videoOther: z.record(z.string(), z.json()), generateAudio: z.boolean(),
});
const attemptSchema = z.object({ taskId: z.uuid(), state: z.enum(["submitting", "running", "interrupted", "succeeded", "failed", "cancelled"]), error: z.string().max(4000) });
const outputSchema = z.object({ path: pathSchema, mimeType: z.string().min(1).max(128), mediaType: z.enum(["image", "video"]) });
const stepSchema = z.object({
  kind: z.enum(["character", "scene", "image", "video"]), targetId: z.string().min(1).max(128), nodeId: z.string().min(1).max(128),
  label: z.string().min(1).max(200), attempts: z.array(attemptSchema).max(20), output: outputSchema.optional(),
});
const resultSchema = z.object({ videoPath: pathSchema, subtitlesPath: z.union([z.literal(""), pathSchema]), createdAt: z.string().max(64), duration: z.number().positive(), sourceHash: z.string().regex(/^[a-f0-9]{64}$/) });
const runSchema = z.object({
  toonflowAutoEpisode: z.literal(true), version: z.literal(1), id: z.uuid(), config: configSchema,
  state: z.enum(["ready", "running", "paused", "failed", "complete"]),
  stage: z.enum(["planning", "references", "images", "videos", "rendering", "complete"]),
  message: z.string().max(4000), createdAt: z.number().finite().nonnegative(), updatedAt: z.number().finite().nonnegative(),
  lease: z.object({ id: z.uuid(), expiresAt: z.number().finite().nonnegative() }).optional(),
  planning: z.array(z.object({ state: z.enum(["submitted", "received", "uncertain"]), text: z.string() })).max(10),
  production: z.unknown().optional(), steps: z.array(stepSchema), renderDirectories: z.array(pathSchema).max(20),
  canvasRevision: z.string().min(1).max(128).optional(), result: resultSchema.optional(), handedOff: z.boolean(),
});
const entitySchema = z.object({ id: z.string().min(1).max(128), name: z.string().min(1).max(120), description: z.string().max(10000), reference: z.unknown() });
const productionSchema = z.object({
  toonflowProduction: z.literal(true), version: z.literal(1), synopsis: z.string().max(20000), scriptPath: pathSchema,
  characters: z.array(entitySchema).max(8), scenes: z.array(entitySchema).min(1).max(8), episodes: z.array(z.unknown()).length(1),
});
const planningEpisodeSchema = episodeSchema.extend({
  shots: episodeSchema.shape.shots.element.extend({
    edit: episodeSchema.shape.shots.element.shape.edit.extend({ videoPath: z.union([z.literal(""), pathSchema]) }),
  }).array().min(1),
});
const nodeReferenceSchema = z.object({ canvasPath: pathSchema, nodeId: z.uuid() });
const taskSchema = z.object({
  version: z.literal(1), taskId: z.uuid(), directory: z.string().min(1).max(4096),
  owner: z.looseObject({ id: z.string().min(1), userName: z.string(), role: z.enum(["user", "admin"]) }).optional(), platform: z.boolean(),
  planHash: z.string().regex(/^[a-f0-9]{64}$/), state: z.enum(["queued", "running", "cancelling", "cancelled", "failed", "complete"]),
  message: z.string().max(4000), createdAt: z.number().finite().nonnegative(), updatedAt: z.number().finite().nonnegative(),
  attempt: z.number().int().min(0).max(100), run: runSchema, activeStepNodeId: z.string().optional(),
  renderTaskId: z.uuid().optional(), workerId: z.uuid().optional(), leaseExpiresAt: z.number().finite().nonnegative().optional(),
  canvasUpdate: z.object({ nodeId: z.string().min(1).max(128), previousRevision: z.string().regex(/^[a-f0-9]{64}$/), revision: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
});

type AutoRun = z.infer<typeof runSchema>;
type AutoStep = AutoRun["steps"][number];
type AutoTask = z.infer<typeof taskSchema>;
type TaskOwner = AuthIdentity | undefined;

function invalid(message: string, status = 409): never { throw Object.assign(new Error(message), { status }); }
function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
function serialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(serialize).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${serialize(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
function ownerId(owner?: AuthIdentity) { return owner?.id ?? "local"; }
function workspaceKey(directory: string) { return hash(process.platform === "win32" ? directory.toLowerCase() : directory); }
function autoDirectory(id: string) { return `autoEpisodes/run${z.uuid().parse(id).replaceAll("-", "")}`; }
function autoRunPath(id: string) { return `${autoDirectory(id)}/run.json`; }
function taskIdentity(task: AutoTask) { return { ownerId: ownerId(task.owner), workspaceKey: workspaceKey(task.directory), platform: task.platform }; }

async function storage() {
  if (!isEnabled()) invalid("请先开启创作平台", 503);
  if (!database) database = (async () => {
    const db = await openDatabase(dirname(conf.path));
    if (!db) invalid("自动生集任务数据库不可用", 503);
    await db.initializeAutoEpisodeTasks();
    return db;
  })().catch(error => { database = undefined; throw error; });
  return database;
}

function parseRun(value: unknown, taskId?: string): AutoRun {
  const run = runSchema.parse(value);
  if (taskId && run.id !== taskId) invalid("自动生集记录标识不一致", 403);
  const root = autoDirectory(run.id);
  const production = run.production === undefined ? undefined : productionSchema.parse(run.production);
  if (!production || production.episodes.length !== 1) invalid("自动生集尚未完成分镜", 409);
  const rawEpisode = production.episodes[0] as Record<string, unknown>;
  const parsedEpisode = planningEpisodeSchema.safeParse(rawEpisode);
  if (!parsedEpisode.success || rawEpisode.id !== run.id || rawEpisode.shots instanceof Array && rawEpisode.shots.length !== run.config.shotCount
    || rawEpisode.canvasPath !== `${root}/canvas.json` || rawEpisode.scriptPath !== `${root}/script.md`) invalid("自动生集分镜或文件范围无效", 400);
  const shotRows = rawEpisode.shots as Record<string, unknown>[];
  if (shotRows.some(shot => typeof shot.prompt !== "string" || shot.prompt.length > 20000 || typeof shot.camera !== "string" || typeof shot.dialogue !== "string")) {
    invalid("自动生集镜头描述无效", 400);
  }
  const characterIds = new Set(production.characters.map(entity => entity.id));
  const sceneIds = new Set(production.scenes.map(entity => entity.id));
  if (characterIds.size !== production.characters.length || sceneIds.size !== production.scenes.length
    || shotRows.some(shot => !Array.isArray(shot.characterIds) || shot.characterIds.length > 8
      || shot.characterIds.some(id => typeof id !== "string" || !characterIds.has(id)) || typeof shot.sceneId !== "string" || !sceneIds.has(shot.sceneId))) {
    invalid("自动生集角色或场景引用无效", 400);
  }
  const expected = [
    ...production.characters.map(entity => `character:${entity.id}`),
    ...production.scenes.map(entity => `scene:${entity.id}`),
    ...shotRows.flatMap(shot => [`image:${String(shot.id)}`, `video:${String(shot.id)}`]),
  ];
  const actual = new Set(run.steps.map(step => `${step.kind}:${step.targetId}`));
  if (actual.size !== run.steps.length || actual.size !== expected.length || expected.some(key => !actual.has(key))) invalid("自动生集步骤与分镜不一致", 400);
  const linkedNodeIds = new Map<string, string>();
  for (const [kind, entities] of [["character", production.characters], ["scene", production.scenes]] as const) {
    for (const entity of entities) {
      const reference = nodeReferenceSchema.parse(entity.reference);
      if (reference.canvasPath !== `${root}/canvas.json`) invalid("自动生集节点引用超出画布范围", 400);
      linkedNodeIds.set(`${kind}:${entity.id}`, reference.nodeId);
    }
  }
  for (const shot of shotRows) for (const kind of ["image", "video"] as const) {
    const reference = nodeReferenceSchema.parse(shot[kind]);
    if (reference.canvasPath !== `${root}/canvas.json`) invalid("自动生集节点引用超出画布范围", 400);
    linkedNodeIds.set(`${kind}:${String(shot.id)}`, reference.nodeId);
  }
  if (run.steps.some(step => linkedNodeIds.get(`${step.kind}:${step.targetId}`) !== step.nodeId)) invalid("自动生集步骤与画布节点绑定不一致", 400);
  if (new Set(run.steps.map(step => step.nodeId)).size !== run.steps.length
    || new Set(run.steps.flatMap(step => step.attempts.map(attempt => attempt.taskId))).size !== run.steps.reduce((sum, step) => sum + step.attempts.length, 0)) invalid("自动生集任务标识重复", 400);
  for (const step of run.steps) {
    if (step.output && (step.output.mediaType !== (step.kind === "video" ? "video" : "image") || !step.output.path.startsWith(`${root}/media/`))) invalid("自动生集素材引用无效", 400);
    if (step.attempts.length > 0 && !step.attempts.every(item => z.uuid().safeParse(item.taskId).success)) invalid("自动生集任务标识无效", 400);
  }
  return run;
}

function planHash(run: AutoRun) {
  const production = productionSchema.parse(run.production);
  const episode = production.episodes[0] as Record<string, unknown>;
  const assembly = episode.assembly && typeof episode.assembly === "object" ? { ...(episode.assembly as Record<string, unknown>) } : {};
  delete assembly.latest;
  return hash(serialize({
    config: run.config,
    synopsis: production.synopsis,
    characters: production.characters,
    scenes: production.scenes,
    steps: run.steps.map(({ kind, targetId, nodeId }) => ({ kind, targetId, nodeId })),
    episode: {
      id: episode.id, name: episode.name, description: episode.description, scriptPath: episode.scriptPath, canvasPath: episode.canvasPath, assembly,
      shots: (episode.shots as Record<string, unknown>[]).map(shot => ({
        id: shot.id, name: shot.name, prompt: shot.prompt, dialogue: shot.dialogue, camera: shot.camera,
        characterIds: shot.characterIds, sceneId: shot.sceneId, image: shot.image, video: shot.video,
      })),
    },
  }));
}

function runPath(directory: string, id: string) { return resolve(directory, autoRunPath(id)); }
async function readRunFile(directory: string, id: string) {
  const { path } = await resolveWorkspacePath(directory, autoRunPath(id));
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxRunSize) invalid("自动生集记录无效或超过大小限制", 400);
  return parseRun(JSON.parse(await readFile(path, "utf8")), id);
}

async function writeRun(task: AutoTask) {
  const target = runPath(task.directory, task.taskId);
  const resolved = await resolveWorkspacePath(task.directory, autoRunPath(task.taskId));
  const release = lockWorkspaceFiles([target]);
  try {
    const info = await lstat(resolved.path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxRunSize) invalid("自动生集记录无效或超过大小限制", 400);
    const saved = parseRun(JSON.parse(await readFile(resolved.path, "utf8")), task.taskId);
    if (planHash(saved) !== task.planHash) invalid("自动生集分镜已被修改，请保留当前文件并重新读取", 409);
    if (saved.handedOff) {
      if (activeStates.has(task.state)) invalid("自动生集已转交制作台，后台已停止继续生成", 409);
      return;
    }
    const content = `${JSON.stringify(task.run, null, 2)}\n`;
    if (Buffer.byteLength(content, "utf8") > maxRunSize) invalid("自动生集记录超过 4 MB", 413);
    await writeAtomic(resolved.path, content);
  } finally { release(); }
}

async function readTask(taskId: string) {
  const row = await (await storage()).getAutoEpisodeTask(taskId);
  if (!row) invalid("未找到自动生集后台任务", 404);
  const task = taskSchema.parse(row.record);
  if (task.taskId !== row.taskId || task.state !== row.state) invalid("自动生集任务记录不一致，请联系管理员核对");
  if (planHash(task.run) !== task.planHash) invalid("自动生集任务计划与记录不一致，请联系管理员核对");
  const identity = taskIdentity(task);
  if (identity.ownerId !== row.ownerId || identity.workspaceKey !== row.workspaceKey || task.platform !== isEnabled()) {
    invalid("自动生集任务归属或运行模式不一致", 403);
  }
  return { row, task };
}

async function serial<T>(key: string, action: () => Promise<T>) {
  const current = (operations.get(key) ?? Promise.resolve()).then(action);
  const tail = current.then(() => {}, () => {});
  operations.set(key, tail);
  try { return await current; }
  finally { if (operations.get(key) === tail) operations.delete(key); }
}

async function update(taskId: string, change: (task: AutoTask) => void, options: { workerId?: string; mirrorRun?: boolean } = {}) {
  return serial(taskId, async () => {
    const { row, task } = await readTask(taskId);
    if (options.workerId && task.workerId !== options.workerId) invalid("自动生集执行租约已失效", 409);
    change(task);
    task.updatedAt = Date.now();
    task.run.updatedAt = task.updatedAt;
    const record = task as unknown as Record<string, unknown>;
    if (!await (await storage()).writeAutoEpisodeTask({ ...row, state: task.state, record, revision: row.revision + 1 }, row.revision)) {
      invalid("自动生集任务已被其他执行器修改", 409);
    }
    if (options.mirrorRun) await writeRun(task);
    return task;
  });
}

async function authorize(task: AutoTask) {
  if (task.platform !== isEnabled()) invalid("平台运行模式已改变，自动生集任务已停止", 403);
  if (await realpath(task.directory) !== task.directory) invalid("自动生集项目目录已改变，请重新选择项目", 403);
  if (!task.platform) return;
  if (!task.owner) invalid("自动生集任务缺少账号身份", 403);
  const db = await storage();
  if (task.owner.role === "admin") {
    if (!await db.getAdmin()) invalid("管理员账号不可用", 403);
    return;
  }
  const user = await db.getUserById(task.owner.id);
  if (!user || user.disabled) invalid("账号已停用，自动生集任务已停止", 403);
  const root = await realpath(resolve(dirname(conf.path), "multiTenant/workspaces", user.id));
  if (!isWithin(root, task.directory)) invalid("自动生集目录超出当前账号工作区", 403);
}

function assertOwner(task: AutoTask, directory: string, owner?: AuthIdentity) {
  if (ownerId(task.owner) !== ownerId(owner) || task.owner?.role !== owner?.role || task.directory !== directory) invalid("只能访问当前账号和项目的自动生集任务", 403);
}

function view(task: AutoTask) {
  return { taskId: task.taskId, state: task.state, message: task.message, createdAt: task.createdAt, updatedAt: task.updatedAt, run: task.run };
}

async function setRun(taskId: string, change: (run: AutoRun, task: AutoTask) => void, workerId?: string) {
  return update(taskId, task => change(task.run, task), { workerId, mirrorRun: true });
}

async function updateCanvas(task: AutoTask, step: AutoStep, workerId: string) {
  const production = productionSchema.parse(task.run.production);
  const episode = production.episodes[0] as Record<string, unknown>;
  const relativeCanvas = pathSchema.parse(episode.canvasPath);
  const resolved = await resolveWorkspacePath(task.directory, relativeCanvas);
  const release = lockWorkspaceFiles([resolved.path]);
  try {
    const info = await lstat(resolved.path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxCanvasSize) invalid("自动生集画布无效或超过大小限制", 400);
    const original = await readFile(resolved.path);
    const revision = hash(original.toString("utf8"));
    const savedUpdate = task.canvasUpdate;
    if (savedUpdate?.nodeId === step.nodeId && revision === savedUpdate.revision) {
      task.run.canvasRevision = revision;
      return;
    }
    if (!task.run.canvasRevision || revision !== task.run.canvasRevision
      || savedUpdate && (savedUpdate.nodeId !== step.nodeId || savedUpdate.previousRevision !== revision)) invalid("自动生集画布已被修改，请保留当前文件并重新读取", 409);
    const canvas = JSON.parse(original.toString("utf8")) as { toonflowCanvas?: unknown; autoEpisodeId?: unknown; nodes?: unknown };
    if (canvas.toonflowCanvas !== true || canvas.autoEpisodeId !== task.taskId || !Array.isArray(canvas.nodes)) invalid("自动生集画布标识不一致", 409);
    const matches = canvas.nodes.filter(entry => entry && typeof entry === "object" && (entry as { id?: unknown }).id === step.nodeId);
    const node = matches[0] as { type?: unknown; data?: Record<string, unknown> } | undefined;
    const expectedType = step.kind === "character" || step.kind === "scene" ? "remote-imageNode"
      : step.kind === "video" ? "remote-videoGenerationNode" : "remote-imageGenerationNode";
    if (matches.length !== 1 || node?.type !== expectedType || !node.data) invalid("自动生集画布节点不存在或类型不一致", 409);
    const outputs = node.data.outputs && typeof node.data.outputs === "object" && !Array.isArray(node.data.outputs)
      ? node.data.outputs as Record<string, unknown> : {};
    const key = step.kind === "video" ? "video" : "image";
    outputs[key] = { dataType: key === "video" ? "VIDEO" : "IMAGE", value: { url: step.output!.path, mimeType: step.output!.mimeType } };
    node.data.outputs = outputs;
    const content = `${JSON.stringify(canvas, null, 2)}\n`;
    if (Buffer.byteLength(content, "utf8") > maxCanvasSize) invalid("自动生集画布超过 2 MB", 413);
    const nextRevision = hash(content);
    if (savedUpdate && savedUpdate.revision !== nextRevision) invalid("自动生集画布检查点不一致，请保留当前文件并核对", 409);
    await update(task.taskId, current => { current.canvasUpdate = { nodeId: step.nodeId, previousRevision: revision, revision: nextRevision }; }, { workerId });
    await writeAtomic(resolved.path, content);
    task.run.canvasRevision = nextRevision;
  } finally { release(); }
}

async function completeStep(taskId: string, stepId: string, workerId: string, results: Awaited<ReturnType<typeof mediaTasks.wait>>, signal?: AbortSignal) {
  const latest = (await readTask(taskId)).task;
  const savedStep = latest.run.steps.find(entry => entry.nodeId === stepId);
  if (!savedStep || savedStep.output) return;
  const output = results.find(item => item.mediaType === (savedStep.kind === "video" ? "video" : "image"));
  if (!output || !output.path.startsWith(`${autoDirectory(taskId)}/media/`) || output.mediaType === "audio") invalid("模型未返回当前自动生集范围内的素材", 409);
  let duration = latest.run.config.duration;
  if (savedStep.kind === "video") {
    const metadata = await readPriceReference(latest.directory, output, "video", signal);
    if (metadata.duration && (!Number.isFinite(metadata.duration) || metadata.duration < 0.1)) invalid("生成视频没有可用时长", 409);
    duration = Math.floor(Math.min(metadata.duration ?? duration, duration) * 24) / 24;
  }
  signal?.throwIfAborted();
  savedStep.output = { path: output.path, mimeType: output.mimeType, mediaType: output.mediaType as "image" | "video" };
  savedStep.attempts.at(-1)!.state = "succeeded";
  savedStep.attempts.at(-1)!.error = "";
  if (savedStep.kind === "video") {
    const production = productionSchema.parse(latest.run.production);
    const episode = production.episodes[0] as Record<string, unknown>;
    const shot = (episode.shots as Record<string, unknown>[]).find(item => item.id === savedStep.targetId)!;
    const edit = shot.edit as Record<string, unknown>;
    edit.videoPath = output.path;
    edit.duration = duration;
    const captions = String(shot.dialogue ?? "").split(/\r?\n/).map(text => text.replace(/[\x00-\x1f<>{}\\]/g, "").trim()).filter(Boolean);
    edit.captions = captions.map((text, index) => ({ id: randomUUID(), start: index * duration / captions.length, end: (index + 1) * duration / captions.length, text }));
  }
  latest.run.message = `已完成：${savedStep.label}`;
  latest.run.updatedAt = Date.now();
  await updateCanvas(latest, savedStep, workerId);
  await update(taskId, task => { task.run = latest.run; task.activeStepNodeId = undefined; task.canvasUpdate = undefined; }, { workerId, mirrorRun: true });
}

async function inspectMediaAttempt(task: AutoTask, taskId: string) {
  const result = await mediaTasks.list(task.directory, { page: 1, pageSize: 50, search: taskId }, task.owner);
  return { task: result.items.find(item => item.taskId === taskId), unreadable: result.unreadable };
}

function stepPrompt(run: AutoRun, step: AutoStep) {
  const production = productionSchema.parse(run.production);
  const character = production.characters.find(item => item.id === step.targetId);
  const scene = production.scenes.find(item => item.id === step.targetId);
  const style = run.config.style || "精致漫剧画风，人物与场景风格统一";
  if (step.kind === "character" || step.kind === "scene") {
    const entity = step.kind === "character" ? character : scene;
    if (!entity) invalid("自动生集角色或场景不存在", 409);
    return `${style}\n${entity.name}：${entity.description}\n${step.kind === "character" ? "角色设定参考图，完整展示外貌和服装，干净背景，不分格。" : "场景设定参考图，展示环境布局与光线，不出现人物。"}无文字、无水印。`;
  }
  const episode = production.episodes[0] as Record<string, unknown>;
  const shot = (episode.shots as Record<string, unknown>[]).find(item => item.id === step.targetId);
  if (!shot) invalid("自动生集镜头不存在", 409);
  const characters = production.characters.filter(item => (shot.characterIds as string[]).includes(item.id));
  const shotScene = production.scenes.find(item => item.id === shot.sceneId);
  const prompt = [shot.prompt, ...characters.map(item => `角色：${item.name}\n${item.description}`), shotScene ? `场景：${shotScene.name}\n${shotScene.description}` : "",
    shot.camera ? `镜头：${shot.camera}` : "", shot.dialogue ? `对白：${shot.dialogue}` : ""].filter(Boolean).join("\n\n");
  return `${style}\n${prompt}\n${step.kind === "image" ? "请严格参考提供的角色和场景图片保持一致，生成本镜头起始画面。" : `以提供的图片为视觉依据，连贯完成本镜头动作，时长 ${run.config.duration} 秒，保持角色服装、外貌和场景一致。`}不要添加字幕、文字、水印或对白气泡。`;
}

function imageRequest(task: AutoTask, step: AutoStep) {
  const references = step.kind === "image" ? task.run.steps.filter(entry => {
    const production = productionSchema.parse(task.run.production);
    const episode = production.episodes[0] as Record<string, unknown>;
    const shot = (episode.shots as Record<string, unknown>[]).find(item => item.id === step.targetId)!;
    return entry.kind === "character" && (shot.characterIds as string[]).includes(entry.targetId)
      || entry.kind === "scene" && entry.targetId === shot.sceneId;
  }).map(entry => {
    if (!entry.output) invalid(`参考素材尚未完成：${entry.label}`, 409);
    return { path: entry.output.path, mimeType: entry.output.mimeType };
  }) : [];
  return { ...task.run.config.imageModel, prompt: stepPrompt(task.run, step), outputDirectory: `${autoDirectory(task.taskId)}/media`,
    ratio: task.run.config.ratio, size: task.run.config.imageSize, other: task.run.config.imageOther, ...(references.length ? { images: references } : {}) };
}

function videoRequest(task: AutoTask, step: AutoStep) {
  const image = task.run.steps.find(entry => entry.kind === "image" && entry.targetId === step.targetId)?.output;
  if (!image) invalid("镜头画面尚未完成", 409);
  const reference = { path: image.path, mimeType: image.mimeType };
  const mode = task.run.config.mode as MediaGenerationRequest["mode"];
  return { ...task.run.config.videoModel, prompt: stepPrompt(task.run, step), outputDirectory: `${autoDirectory(task.taskId)}/media`,
    ratio: task.run.config.ratio, duration: task.run.config.duration, resolution: task.run.config.resolution,
    generateAudio: task.run.config.generateAudio, other: task.run.config.videoOther, mode,
    ...(mode === "endFrameOptional" ? { firstFrame: reference } : mode === "startFrameOptional" ? { lastFrame: reference } : { images: [reference] }),
  };
}

async function delay(milliseconds: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolveDelay, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolveDelay(); }, milliseconds);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function generateStep(taskId: string, stepId: string, workerId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let task = (await readTask(taskId)).task;
  const step = task.run.steps.find(entry => entry.nodeId === stepId);
  if (!step || step.output) return;
  let attempt = step.attempts.at(-1);
  if (attempt && ["failed", "cancelled"].includes(attempt.state)) invalid("此步骤已明确失败或取消，请选择重试此步骤", 409);
  if (!attempt) {
    attempt = { taskId: randomUUID(), state: "submitting", error: "" };
    task = await setRun(taskId, run => { run.steps.find(entry => entry.nodeId === stepId)!.attempts.push(attempt!); }, workerId);
  }
  await setRun(taskId, run => { run.message = `提交${step.kind === "video" ? "视频" : "图片"}：${step.label}`; }, workerId);
  signal.throwIfAborted();
  const current = (await readTask(taskId)).task;
  const currentStep = current.run.steps.find(entry => entry.nodeId === stepId)!;
  try {
    const request = currentStep.kind === "video" ? videoRequest(current, currentStep) : imageRequest(current, currentStep);
    signal.throwIfAborted();
    await mediaTasks.start(current.directory, attempt.taskId, currentStep.kind === "video" ? "video" : "image", request, {
      nodeId: currentStep.nodeId, canvasPath: `${autoDirectory(taskId)}/canvas.json`,
    }, current.owner);
    signal.throwIfAborted();
    const [status] = await mediaTasks.status(current.directory, [attempt.taskId], true, current.owner);
    if (!status) invalid("无法读取媒体任务状态", 409);
    let results = status.result?.code === 200 && status.result.data ? status.result.data : undefined;
    if (status.result && status.result.code !== 200) throw Object.assign(new Error(status.result.message), { status: status.result.code });
    await setRun(taskId, run => {
      const savedAttempt = run.steps.find(entry => entry.nodeId === stepId)!.attempts.at(-1)!;
      savedAttempt.state = status.state === "interrupted" ? "interrupted" : "running";
      run.message = `生成${currentStep.kind === "video" ? "视频" : "图片"}：${currentStep.label}`;
    }, workerId);
    if (!results) results = await mediaTasks.wait(current.directory, attempt.taskId, current.owner, signal);
    signal.throwIfAborted();
    await completeStep(taskId, stepId, workerId, results, signal);
  } catch (cause) {
    if (!attempt) throw cause;
    if (signal.aborted) await mediaTasks.cancel(task.directory, [attempt.taskId], task.owner)
      .catch(error => console.warn("自动生集媒体步骤取消失败", taskId, error));
    const inspected = await inspectMediaAttempt(task, attempt.taskId).catch(() => undefined);
    const mediaTask = inspected?.task;
    if (mediaTask?.state === "succeeded" && mediaTask.result?.code === 200 && mediaTask.result.data) {
      await completeStep(taskId, stepId, workerId, mediaTask.result.data).catch(error => console.error("自动生集已完成素材未能同步", taskId, error));
    }
    const failureMessage = (cause instanceof Error ? cause.message : "媒体生成失败").slice(0, 4000);
    await update(taskId, savedTask => {
      const savedAttempt = savedTask.run.steps.find(entry => entry.nodeId === stepId)?.attempts.at(-1);
      if (savedAttempt && savedAttempt.state !== "succeeded") {
        const missing = !mediaTask && inspected?.unreadable === 0;
        savedAttempt.state = mediaTask?.state === "cancelled" || signal.aborted && missing ? "cancelled"
          : mediaTask?.state === "failed" || missing ? "failed" : "interrupted";
        savedAttempt.error = failureMessage;
      }
      savedTask.activeStepNodeId = stepId;
      savedTask.message = savedAttempt?.state === "interrupted"
        ? "媒体任务状态未知，已保留原任务；继续时会复查同一任务，不会创建新任务。"
        : savedAttempt?.error || failureMessage;
      savedTask.run.message = savedTask.message;
    }, { workerId, mirrorRun: true });
    throw cause;
  }
}

async function render(taskId: string, workerId: string, signal: AbortSignal) {
  let task = (await readTask(taskId)).task;
  const production = productionSchema.parse(task.run.production);
  const episode = production.episodes[0] as unknown as RenderEpisode;
  if (!task.renderTaskId) {
    task = await update(taskId, current => { current.renderTaskId = randomUUID(); }, { workerId });
  }
  const renderTaskId = task.renderTaskId!;
  const initial = await episodeRender.start(task.directory, episode, renderTaskId, task.owner);
  if (!task.run.renderDirectories.includes(initial.runPath)) {
    task = await setRun(taskId, run => { run.renderDirectories.push(initial.runPath); }, workerId);
  }
  while (true) {
    signal.throwIfAborted();
    const result = await episodeRender.status(task.directory, renderTaskId, task.owner);
    if (result.state === "succeeded" && result.result) {
      const completed = result.result;
      await setRun(taskId, run => {
        run.result = completed;
        const savedProduction = productionSchema.parse(run.production);
        const savedEpisode = savedProduction.episodes[0] as Record<string, unknown>;
        const assembly = savedEpisode.assembly as Record<string, unknown>;
        assembly.latest = completed;
        run.stage = "complete";
        run.state = "complete";
        run.message = "整集粗剪已生成，可下载或转到制作台精修";
      }, workerId);
      return;
    }
    if (["failed", "cancelled"].includes(result.state)) throw Object.assign(new Error(result.message || "整集合成失败"), { status: result.state === "cancelled" ? 499 : 500 });
    await update(taskId, current => {
      current.message = result.message || "正在合成整集粗剪…";
      current.run.message = current.message;
    }, { workerId });
    await delay(2000, signal);
  }
}

async function stopTask(taskId: string, workerId: string) {
  const task = (await readTask(taskId)).task;
  const step = task.run.steps.find(entry => entry.nodeId === task.activeStepNodeId);
  const attempt = step?.attempts.at(-1);
  if (attempt && attempt.state !== "succeeded") {
    await mediaTasks.cancel(task.directory, [attempt.taskId], task.owner);
    const inspected = await inspectMediaAttempt(task, attempt.taskId);
    if (inspected.task?.state === "succeeded" && inspected.task.result?.code === 200 && inspected.task.result.data) {
      await completeStep(taskId, step!.nodeId, workerId, inspected.task.result.data);
    } else if (inspected.task?.state === "cancelled" || inspected.task?.state === "failed") {
      await setRun(taskId, run => {
        const saved = run.steps.find(entry => entry.nodeId === step!.nodeId)!.attempts.at(-1)!;
        saved.state = inspected.task!.state === "cancelled" ? "cancelled" : "failed";
        saved.error = inspected.task!.result?.message || "生成已取消";
      }, workerId);
    }
  }
  if (task.renderTaskId) await episodeRender.cancel(task.directory, task.renderTaskId, task.owner).catch(cause => {
    if ((cause as { status?: number }).status !== 404) throw cause;
  });
  return update(taskId, current => {
    current.state = "cancelled";
    current.message = "自动生集已取消，已完成素材保留。";
    current.run.state = "paused";
    current.run.message = current.message;
    current.run.lease = undefined;
    current.workerId = undefined;
    current.leaseExpiresAt = undefined;
  }, { workerId, mirrorRun: true });
}

async function processTask(taskId: string, controller: AbortController) {
  let workerId = instanceId;
  let lease: ReturnType<typeof setInterval> | undefined;
  try {
    let task = await claim(taskId, workerId);
    if (!task) return;
    if (task.state === "cancelling") { await stopTask(taskId, workerId); return; }
    if (task.state !== "running") return;
    workers.set(taskId, controller);
    await authorize(task);
    lease = setInterval(() => {
      void update(taskId, current => {
        if (current.state === "cancelling") {
          controller.abort(new Error("自动生集已取消"));
          return;
        }
        if (current.state !== "running" || current.workerId !== workerId) {
          controller.abort(new Error("自动生集执行租约已失效"));
          return;
        }
        current.leaseExpiresAt = Date.now() + leaseDuration;
      }, { workerId }).catch(() => controller.abort(new Error("自动生集执行租约已失效")));
    }, 20000);
    task = await setRun(taskId, run => { run.state = "running"; run.lease = undefined; run.message = "服务端正在继续自动生集，可关闭页面"; }, workerId);
    const stages = [
      { stage: "references" as const, kinds: ["character", "scene"] as const, label: "角色与场景" },
      { stage: "images" as const, kinds: ["image"] as const, label: "镜头画面" },
      { stage: "videos" as const, kinds: ["video"] as const, label: "镜头视频" },
    ];
    for (const stage of stages) {
      task = await setRun(taskId, run => { run.stage = stage.stage; run.message = `开始生成${stage.label}`; }, workerId);
      for (const step of task.run.steps.filter(entry => stage.kinds.includes(entry.kind as never))) {
        controller.signal.throwIfAborted();
        const current = (await readTask(taskId)).task;
        if (current.run.steps.find(entry => entry.nodeId === step.nodeId)?.output) continue;
        await update(taskId, job => { job.activeStepNodeId = step.nodeId; }, { workerId });
        await generateStep(taskId, step.nodeId, workerId, controller.signal);
        task = (await readTask(taskId)).task;
      }
    }
    controller.signal.throwIfAborted();
    task = await setRun(taskId, run => { run.stage = "rendering"; run.message = "正在合成整集粗剪…"; }, workerId);
    await render(taskId, workerId, controller.signal);
    await update(taskId, current => {
      current.state = "complete";
      current.message = current.run.message;
      current.workerId = undefined;
      current.leaseExpiresAt = undefined;
      current.activeStepNodeId = undefined;
    }, { workerId, mirrorRun: true });
  } catch (cause) {
    const current = await readTask(taskId).catch(() => undefined);
    if (controller.signal.aborted && current?.task.workerId === workerId && current.task.state === "cancelling") {
      await stopTask(taskId, workerId).catch(error => console.error("自动生集停止状态尚待恢复", taskId, error));
      return;
    }
    await update(taskId, task => {
      if (task.state === "cancelling") return;
      task.state = "failed";
      task.message = (cause instanceof Error ? cause.message : "自动生集失败").replaceAll(task.directory, ".").slice(0, 4000);
      task.run.state = "failed";
      task.run.message = task.message;
      task.run.lease = undefined;
      if (task.activeStepNodeId) {
        const attempt = task.run.steps.find(entry => entry.nodeId === task.activeStepNodeId)?.attempts.at(-1);
        if (attempt && !["succeeded", "failed", "cancelled"].includes(attempt.state)) {
          attempt.state = "interrupted";
          attempt.error = task.message;
        }
      }
      task.workerId = undefined;
      task.leaseExpiresAt = undefined;
    }, { workerId, mirrorRun: true }).catch(error => console.error("自动生集任务状态保存失败", taskId, error));
  } finally {
    if (lease) clearInterval(lease);
    workers.delete(taskId);
  }
}

async function claim(taskId: string, workerId: string) {
  return serial(taskId, async () => {
    const { row, task } = await readTask(taskId);
    const expired = (task.leaseExpiresAt ?? 0) <= Date.now();
    if (task.state === "cancelling") {
      if (!expired) return undefined;
      task.workerId = workerId;
      task.leaseExpiresAt = Date.now() + leaseDuration;
    } else if (task.state === "queued" || task.state === "running" && expired) {
      if (task.attempt >= maxTaskAttempts) {
        task.state = "failed";
        task.message = "自动生集恢复次数已达上限，请核对现有媒体任务后再继续。";
        task.run.state = "failed";
        task.run.message = task.message;
        task.workerId = undefined;
        task.leaseExpiresAt = undefined;
      } else {
        task.state = "running";
        task.workerId = workerId;
        task.leaseExpiresAt = Date.now() + leaseDuration;
        task.attempt++;
        task.message = "服务端正在继续自动生集，可关闭页面";
        task.run.state = "running";
      }
    } else return undefined;
    task.updatedAt = Date.now();
    task.run.updatedAt = task.updatedAt;
    const record = task as unknown as Record<string, unknown>;
    if (!await (await storage()).writeAutoEpisodeTask({ ...row, state: task.state, record, revision: row.revision + 1 }, row.revision)) return undefined;
    await writeRun(task);
    return task;
  });
}

function enqueue(taskId: string) {
  pending.set(taskId, true);
  if (started) void drain();
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (pending.size) {
      const taskId = pending.keys().next().value!;
      pending.delete(taskId);
      const controller = new AbortController();
      try {
        const { task } = await readTask(taskId);
        if (!activeStates.has(task.state)) continue;
        if (task.owner) await runWithIdentity(task.owner, () => processTask(taskId, controller));
        else await processTask(taskId, controller);
      }
      catch (error) { console.error("自动生集后台任务未能保存状态", taskId, error); }
    }
  } finally { draining = false; }
}

async function pump() {
  if (!isEnabled()) return;
  const rows = await (await storage()).listAutoEpisodeTasks({ pending: true, limit: 1000 });
  for (const row of rows) {
    const task = taskSchema.safeParse(row.record);
    if (task.success && (task.data.state === "queued" || ["running", "cancelling"].includes(task.data.state) && (task.data.leaseExpiresAt ?? 0) <= Date.now())) enqueue(row.taskId);
  }
}

export async function startAutoEpisodeRuntime() {
  if (started) return;
  if (!isEnabled()) return;
  if (!runtimeStarting) runtimeStarting = (async () => {
    const rows = await (await storage()).listAutoEpisodeTasks({ pending: true, limit: 1000 });
    started = true;
    for (const row of rows.toReversed()) pending.set(row.taskId, true);
    const timer = setInterval(() => { void pump().catch(error => console.error("自动生集队列检查失败", error)); }, 10000);
    timer.unref();
    void drain();
  })().finally(() => { runtimeStarting = undefined; });
  await runtimeStarting;
}

export async function start(directory: string, taskId: string, owner?: AuthIdentity, retryStep?: string) {
  if (!started) {
    if (!isEnabled()) invalid("请先开启创作平台", 503);
    await startAutoEpisodeRuntime();
  }
  if (!started) invalid("自动生集后台服务尚未启动", 503);
  if (isEnabled() && !owner) invalid("请先登录创作平台", 401);
  taskId = z.uuid().parse(taskId);
  directory = await realpath(directory);
  const run = await readRunFile(directory, taskId);
  if (run.handedOff) invalid("自动生集已转交制作台，不能继续后台生成", 409);
  const initial: AutoTask = {
    version: 1, taskId, directory, owner, platform: isEnabled(), planHash: planHash(run), state: "queued",
    message: "已提交后台任务，服务端将继续执行", createdAt: Date.now(), updatedAt: Date.now(), attempt: 0, run,
  };
  await authorize(initial);
  return serial("submission", () => serial(taskId, async () => {
    const db = await storage();
    const existing = await db.getAutoEpisodeTask(taskId);
    if (existing) {
      const task = taskSchema.parse(existing.record);
      assertOwner(task, directory, owner);
      if (task.planHash !== initial.planHash) invalid("同一自动生集编号不能用于不同的分镜设置", 409);
      if (activeStates.has(task.state) || task.state === "complete") return view(task);
      const restarted = await readRunFile(directory, taskId);
      if (planHash(restarted) !== task.planHash) invalid("自动生集分镜已被修改，请先恢复原计划", 409);
      if (restarted.handedOff) invalid("自动生集已转交制作台，不能继续后台生成", 409);
      if (retryStep) {
        const step = task.run.steps.find(entry => entry.nodeId === retryStep);
        const previous = step?.attempts.at(-1);
        if (!step || step.output || !previous || !["failed", "cancelled"].includes(previous.state) || step.attempts.length >= 20) invalid("仅可重试已明确失败或取消的步骤", 409);
        step.attempts.push({ taskId: randomUUID(), state: "submitting", error: "" });
      } else if (task.run.steps.some(step => !step.output && ["failed", "cancelled"].includes(step.attempts.at(-1)?.state ?? ""))) return view(task);
      if (task.run.stage === "rendering" && task.renderTaskId) {
        const render = await episodeRender.status(task.directory, task.renderTaskId, task.owner).catch(() => undefined);
        if (render && ["failed", "cancelled"].includes(render.state)) task.renderTaskId = randomUUID();
      }
      const rows = await db.listAutoEpisodeTasks({ pending: true, limit: maxPendingTasks + 1 });
      const otherRows = rows.filter(row => row.taskId !== taskId);
      if (otherRows.length >= maxPendingTasks || otherRows.filter(row => row.ownerId === ownerId(owner)).length >= userPendingTasks) invalid("自动生集后台队列已满，请等待其他任务完成", 429);
      task.state = "queued";
      task.message = "已重新提交后台任务，服务端将继续执行";
      task.workerId = undefined;
      task.leaseExpiresAt = undefined;
      task.activeStepNodeId = undefined;
      task.updatedAt = Date.now();
      task.run.state = "running";
      task.run.message = task.message;
      if (!await db.writeAutoEpisodeTask({ ...existing, state: task.state, record: task as unknown as Record<string, unknown>, revision: existing.revision + 1 }, existing.revision)) invalid("自动生集任务已被其他窗口更新", 409);
      await writeRun(task);
      enqueue(taskId);
      return view(task);
    }
    const rows = await db.listAutoEpisodeTasks({ pending: true, limit: maxPendingTasks + 1 });
    if (rows.length >= maxPendingTasks || rows.filter(row => row.ownerId === ownerId(owner)).length >= userPendingTasks) invalid("自动生集后台队列已满，请等待其他任务完成", 429);
    initial.run.state = "running";
    initial.run.message = initial.message;
    if (!await db.writeAutoEpisodeTask({ taskId, ownerId: ownerId(owner), workspaceKey: workspaceKey(directory), state: initial.state,
      record: initial as unknown as Record<string, unknown>, revision: 1, createdAt: initial.createdAt }, 0)) invalid("自动生集任务编号已存在，请重新读取");
    await writeRun(initial);
    enqueue(taskId);
    return view(initial);
  }));
}

export async function status(directory: string, taskId: string, owner?: AuthIdentity) {
  if (!started && isEnabled()) await startAutoEpisodeRuntime();
  if (!started) invalid("自动生集后台服务尚未启动", 503);
  directory = await realpath(directory);
  taskId = z.uuid().parse(taskId);
  return serial(taskId, async () => {
    const { task } = await readTask(taskId);
    assertOwner(task, directory, owner);
    if (task.state === "running" && (task.leaseExpiresAt ?? 0) <= Date.now()) enqueue(task.taskId);
    if (!activeStates.has(task.state)) await writeRun(task);
    return view(task);
  });
}

export async function cancel(directory: string, taskId: string, owner?: AuthIdentity) {
  if (!started) {
    if (!isEnabled()) invalid("请先开启创作平台", 503);
    await startAutoEpisodeRuntime();
  }
  directory = await realpath(directory);
  const { task } = await readTask(z.uuid().parse(taskId));
  assertOwner(task, directory, owner);
  if (!activeStates.has(task.state)) return view(task);
  const saved = await update(taskId, current => {
    if (!activeStates.has(current.state)) return;
    current.state = "cancelling";
    current.message = "正在停止自动生集…";
  }, { mirrorRun: true });
  workers.get(taskId)?.abort(new Error("自动生集已取消"));
  if (saved.state === "cancelling") {
    const step = saved.run.steps.find(entry => entry.nodeId === saved.activeStepNodeId);
    const attempt = step?.attempts.at(-1);
    if (attempt && !["succeeded", "failed", "cancelled"].includes(attempt.state)) {
      const stopMedia = () => mediaTasks.cancel(saved.directory, [attempt.taskId], saved.owner);
      void (saved.owner ? runWithIdentity(saved.owner, stopMedia) : stopMedia())
        .catch(error => console.warn("自动生集媒体步骤取消失败", taskId, error));
    }
    if (!workers.has(taskId)) enqueue(taskId);
  }
  return view(saved);
}

const taskInput = z.object({ directory: z.string().min(1).max(4096), taskId: z.uuid() });
export const taskSchemas = { task: taskInput, start: taskInput.extend({ retryStep: z.string().min(1).max(128).optional() }) };
