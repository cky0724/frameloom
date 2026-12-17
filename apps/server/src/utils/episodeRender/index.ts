import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { createReadStream, link, lstat, mkdir, readFile, realpath, writeAtomic } from "@toonflow/file";
import { openDatabase } from "@toonflow/multi-tenant-db";
import type { AdminDatabase, RenderTaskRecord } from "@toonflow/multi-tenant-db";
import type { AuthIdentity } from "@toonflow/multi-tenant-auth";
import { createFfmpegClient } from "@toonflow/ffmpeg/client";
import { episodeSnapshot, episodeSubtitles, runEpisodeCommand } from "@toonflow/ffmpeg/episode";
import type { RenderEpisode, RenderResult, RenderTask } from "@toonflow/ffmpeg/episode";
import conf from "@/utils/conf";
import { isEnabled } from "@/utils/multiTenant/mode";
import { runWithIdentity } from "@/utils/multiTenant/context";
import { isWithin, lockWorkspaceFiles, resolveWorkspacePath } from "@/utils/workspace/files";
import { executeWorkspaceFfmpeg, prepareWorkspaceFfmpeg } from "@/utils/ffmpeg";
import { episodeSchema } from "./input";
import { executeEpisodeRender } from "./execute";
export { startSchema, taskSchema, listSchema } from "./input";

type Fingerprint = { path: string; hash: string; size: number };
type Job = {
  version: 1; taskId: string; directory: string; owner?: AuthIdentity; platform: boolean; episode: RenderEpisode;
  runPath: string; sourceHash: string; requestHash: string; state: RenderTask["state"]; message: string;
  createdAt: number; updatedAt: number; attempt: number; inputs?: Fingerprint[];
  completed: Record<string, Fingerprint>; result?: RenderResult;
};
const activeStates = new Set(["queued", "running", "cancelling"]);
const pending = new Map<string, true>();
const operations = new Map<string, Promise<void>>();
let database: Promise<AdminDatabase> | undefined;
let started = false;
let draining = false;
let active: { id: string; controller: AbortController } | undefined;

function invalid(message: string, status = 409): never { throw Object.assign(new Error(message), { status }); }
function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
function workspaceKey(directory: string) { return hash(process.platform === "win32" ? directory.toLowerCase() : directory); }
function ownerId(owner?: AuthIdentity) { return owner?.id ?? "local"; }
async function storage() {
  if (!database) database = (async () => {
    const db = await openDatabase(dirname(conf.path), true);
    if (!db) invalid("成片任务数据库不可用", 503);
    await db.initializeRenderTasks();
    return db;
  })().catch(error => { database = undefined; throw error; });
  return database;
}
async function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
  const current = (operations.get(id) ?? Promise.resolve()).then(action);
  const tail = current.then(() => {}, () => {});
  operations.set(id, tail);
  try { return await current; }
  finally { if (operations.get(id) === tail) operations.delete(id); }
}
function decode(row: RenderTaskRecord): Job {
  const job = row.record as unknown as Job;
  if (job.version !== 1 || job.taskId !== row.taskId || ownerId(job.owner) !== row.ownerId
    || workspaceKey(job.directory) !== row.workspaceKey || job.state !== row.state
    || job.runPath !== `exports/render${job.taskId.replaceAll("-", "")}`) invalid("成片任务记录不一致，请保留文件并联系管理员");
  const parsed = episodeSchema.safeParse(job.episode);
  if (!parsed.success || hash(episodeSnapshot(parsed.data)) !== job.sourceHash
    || !Number.isInteger(job.attempt) || job.attempt < 0 || job.attempt > 20 || !job.completed || typeof job.completed !== "object") invalid("成片计划或检查点格式无效，请联系管理员核对");
  job.episode = parsed.data;
  return job;
}
async function read(id: string) {
  const row = await (await storage()).getRenderTask(id);
  if (!row) invalid("未找到成片任务", 404);
  return { row, job: decode(row) };
}
async function update(id: string, change: (job: Job) => void) {
  return serial(id, async () => {
    const { row, job } = await read(id);
    change(job);
    job.updatedAt = Date.now();
    if (!await (await storage()).writeRenderTask({ ...row, state: job.state, record: job as unknown as Record<string, unknown>, revision: row.revision + 1 }, row.revision)) {
      invalid("成片任务已被其他执行器修改，请联系管理员核对");
    }
    return job;
  });
}
function view(job: Job): RenderTask {
  return { taskId: job.taskId, episodeId: job.episode.id, name: job.episode.name, runPath: job.runPath, sourceHash: job.sourceHash,
    state: job.state, message: job.message, createdAt: job.createdAt, updatedAt: job.updatedAt,
    attempt: job.attempt, completedSteps: Object.keys(job.completed).length, ...(job.result ? { result: job.result } : {}) };
}
function assertOwner(job: Job, directory: string, owner?: AuthIdentity) {
  if (ownerId(job.owner) !== ownerId(owner) || job.platform !== isEnabled() || workspaceKey(directory) !== workspaceKey(job.directory)) invalid("只能访问本人当前项目的成片任务", 403);
}
async function authorize(job: Job) {
  if (job.platform !== isEnabled()) invalid("平台运行模式已改变，请重新提交成片任务", 403);
  if (await realpath(job.directory) !== job.directory) invalid("项目目录已改变，请保留导出文件并重新选择项目", 403);
  if (!job.platform) return;
  const db = await storage();
  if (!job.owner) invalid("成片任务缺少账号身份", 403);
  if (job.owner.role === "admin") {
    if (!await db.getAdmin()) invalid("管理员账号不可用", 403);
    return;
  }
  const user = await db.getUserById(job.owner.id);
  if (!user || user.disabled) invalid("账号已停用，成片任务已停止", 403);
  const root = await realpath(resolve(dirname(conf.path), "multiTenant/workspaces", user.id));
  if (!isWithin(root, job.directory)) invalid("成片目录超出账号工作区", 403);
}
async function filePath(job: Job, path: string) { return (await resolveWorkspacePath(job.directory, path)).path; }
async function fingerprint(job: Job, path: string): Promise<Fingerprint> {
  const target = await filePath(job, path);
  const info = await lstat(target);
  if (!info.isFile() || info.isSymbolicLink() || info.size <= 0) invalid("成片素材或处理产物无效");
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(target)) digest.update(chunk);
  return { path, hash: digest.digest("hex"), size: info.size };
}
async function verify(job: Job, expected: Fingerprint) {
  const actual = await fingerprint(job, expected.path);
  if (actual.hash !== expected.hash || actual.size !== expected.size) invalid("素材或已完成步骤的文件已变化，已保留导出文件；请核对后重新导出");
}
async function directory(job: Job, path: string) {
  const target = await filePath(job, path);
  const release = lockWorkspaceFiles([target]);
  try {
    try { await mkdir(target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const info = await lstat(target);
    if (!info.isDirectory() || info.isSymbolicLink()) invalid("成片输出目录无效", 403);
  } finally { release(); }
}
async function write(job: Job, path: string, content: string | Uint8Array) {
  const target = await filePath(job, path);
  const release = lockWorkspaceFiles([target]);
  try {
    try { await writeAtomic(target, content, { exclusive: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!Buffer.from(await readFile(target)).equals(Buffer.from(content))) invalid("成片记录已被修改，已保留文件，请核对后重新导出");
    }
  } finally { release(); }
}
async function mirror(job: Job) {
  const target = await filePath(job, `${job.runPath}/renderStatus.json`);
  const release = lockWorkspaceFiles([target]);
  try { await writeAtomic(target, JSON.stringify({ version: 2, taskId: job.taskId, state: job.state, message: job.message, updatedAt: new Date(job.updatedAt).toISOString() }, null, 2)); }
  finally { release(); }
}
async function execute(id: string, controller: AbortController) {
  let job = (await read(id)).job;
  try {
    await authorize(job);
    if (job.state === "cancelling") controller.abort();
    controller.signal.throwIfAborted();
    job = await update(id, current => {
      if (current.attempt >= 20) invalid("成片恢复次数已达上限，请保留文件并重新导出");
      current.attempt++;
      current.state = "running";
      current.message = current.attempt > 1 ? "服务已恢复，校验完成步骤后继续…" : "准备后台成片…";
    });
    await directory(job, "exports");
    await directory(job, job.runPath);
    await write(job, `${job.runPath}/renderPlan.json`, JSON.stringify({ version: 2, taskId: id, createdAt: new Date(job.createdAt).toISOString(), sourceHash: job.sourceHash, episode: job.episode }, null, 2));
    const paths = await prepareWorkspaceFfmpeg(controller.signal);
    const sourcePaths = [...new Set(job.episode.shots.flatMap(shot => [shot.edit!.videoPath, shot.edit!.voicePath]).concat(job.episode.assembly!.musicPath).filter(Boolean))];
    if (!job.inputs) {
      const inputs: Fingerprint[] = [];
      for (const path of sourcePaths) {
        const release = lockWorkspaceFiles([await filePath(job, path)]);
        try { inputs.push(await fingerprint(job, path)); } finally { release(); }
      }
      job = await update(id, current => { current.inputs = inputs; });
    }
    const beforeExecute = async (allInputs = false) => {
      controller.signal.throwIfAborted();
      await authorize(job);
      if (allInputs) for (const input of job.inputs!) await verify(job, input);
    };
    await beforeExecute(true);
    const auxiliary = new Map<string, Fingerprint>();
    const ffmpeg = createFfmpegClient(job.directory, (request, emit, signal) => executeWorkspaceFfmpeg(job.directory, request, emit, signal, paths, async () => {
      await beforeExecute();
      const proofs = new Map([...job.inputs!, ...Object.values(job.completed), ...auxiliary.values()].map(proof => [proof.path, proof]));
      const inputs = [request.options.source, ...request.calls.filter(call => call.method === "input").map(call => call.args[0] as string), request.options.subtitles?.path].filter((path): path is string => !!path);
      for (const path of new Set(inputs)) {
        const proof = proofs.get(path);
        if (!proof) invalid("成片输入缺少完成证明，请保留文件并核对");
        await verify(job, proof);
      }
      // 输入输出锁取得后再次拒绝已有输出，避免覆盖外部加入的文件或中断产物。
      for (const call of request.calls.filter(call => call.method === "output")) {
        const target = await filePath(job, call.args[0] as string);
        if (await lstat(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return null; })) invalid("本轮输出文件已存在，已保留文件，请重新导出");
      }
    }), controller.signal);
    const result = await executeEpisodeRender({
      episode: job.episode, ffmpeg, runPath: job.runPath, signal: controller.signal,
      write: async (path, content) => { await write(job, path, content); auxiliary.set(path, await fingerprint(job, path)); },
      report: async message => {
        controller.signal.throwIfAborted();
        job = await update(id, current => { if (current.state === "cancelling") controller.abort(); else current.message = message; });
        controller.signal.throwIfAborted();
        await mirror(job);
      },
      step: async (key, build) => {
        controller.signal.throwIfAborted();
        const previous = job.completed[key];
        if (previous) { await beforeExecute(); await verify(job, previous); return previous.path; }
        const path = `${job.runPath}/attempt${job.attempt}${key}.mp4`;
        const target = await filePath(job, path);
        if (await lstat(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return null; })) invalid("本轮输出文件已存在，请保留文件并重新导出");
        await runEpisodeCommand(build(path), controller.signal);
        controller.signal.throwIfAborted();
        const proof = await fingerprint(job, path);
        job = await update(id, current => { current.completed[key] = proof; });
        return path;
      },
      publish: async (path, subtitlesPath, duration) => {
        await beforeExecute(true);
        for (const proof of Object.values(job.completed)) await verify(job, proof);
        const videoPath = `${job.runPath}/film.mp4`;
        const source = await filePath(job, path);
        const target = await filePath(job, videoPath);
        const release = lockWorkspaceFiles([source, target]);
        try {
          try { await link(source, target); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
          const actual = await fingerprint(job, videoPath);
          const proof = job.completed.final!;
          if (actual.hash !== proof.hash || actual.size !== proof.size) invalid("成片文件与完成证明不一致，请保留文件并核对");
        } finally { release(); }
        const resultPath = `${job.runPath}/renderResult.json`;
        let result: RenderResult = { videoPath, subtitlesPath, createdAt: new Date().toISOString(), duration, sourceHash: job.sourceHash };
        const saved = await lstat(await filePath(job, resultPath)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return null; });
        if (saved) {
          const previous = JSON.parse(await readFile(await filePath(job, resultPath), "utf8")) as RenderResult;
          if (previous.videoPath !== videoPath || previous.subtitlesPath !== subtitlesPath || previous.sourceHash !== job.sourceHash || previous.duration !== duration) invalid("成片完成记录已变化，请保留文件并核对");
          result = previous;
        }
        await write(job, resultPath, JSON.stringify(result, null, 2));
        return result;
      },
    });
    // 完成证明已持久化后不再响应迟到的取消，避免已交付成片显示为取消。
    job = await update(id, current => { current.result = result; current.state = "succeeded"; current.message = "整集成片已完成，可预览或下载"; });
    await mirror(job);
  } catch (error) {
    job = await update(id, current => {
      if (current.state === "succeeded") return;
      current.state = controller.signal.aborted || current.state === "cancelling" ? "cancelled" : "failed";
      current.message = current.state === "cancelled" ? "后台成片已停止，已产生的文件保留。" : (error instanceof Error ? error.message : "成片失败").replaceAll(job.directory, ".").slice(0, 2000);
    });
    if (await lstat(await filePath(job, job.runPath)).catch(() => null)) await mirror(job);
  }
}
function enqueue(id: string) { pending.set(id, true); if (started) void drain(); }
async function drain() {
  if (draining) return;
  draining = true;
  try {
    // ACT: 单实例串行合成，最多接收50个未完成任务、每账号3个；SQL CAS不等同于跨实例执行租约。
    while (pending.size) {
      const id = pending.keys().next().value!;
      pending.delete(id);
      const controller = new AbortController();
      active = { id, controller };
      try {
        const job = (await read(id)).job;
        if (!activeStates.has(job.state)) continue;
        if (job.owner) await runWithIdentity(job.owner, () => execute(id, controller));
        else await execute(id, controller);
      } catch { console.error("成片后台任务未能保存状态，请核对任务", id); }
      finally { active = undefined; }
    }
  } finally { draining = false; }
}
export async function startEpisodeRenderRuntime() {
  if (started) return;
  const db = await storage();
  const rows = await db.listRenderTasks({ pending: true, limit: 1000 });
  started = true;
  for (const row of rows.toReversed()) pending.set(row.taskId, true);
  void drain();
}
export async function start(directory: string, episode: RenderEpisode, taskId: string, owner?: AuthIdentity) {
  if (!started) invalid("后台成片服务尚未启动", 503);
  if (isEnabled() && !owner) invalid("请先登录创作平台", 401);
  if (Buffer.byteLength(JSON.stringify(episode)) > 4 * 1024 * 1024) invalid("成片计划超过4MB，请拆分集数", 413);
  try { episodeSubtitles(episode); }
  catch (error) { invalid(error instanceof Error ? error.message : "字幕设置无效", 400); }
  return serial("submission", async () => {
    const db = await storage();
    const sourceHash = hash(episodeSnapshot(episode));
    const requestHash = hash(JSON.stringify([workspaceKey(directory), ownerId(owner), episode.id, sourceHash]));
    const existing = await db.getRenderTask(taskId);
    if (existing) {
      const job = decode(existing);
      assertOwner(job, directory, owner);
      if (job.requestHash !== requestHash) invalid("同一成片编号不能用于不同设置，请先核对原任务");
      return view(job);
    }
    const rows = await db.listRenderTasks({ pending: true, limit: 51 });
    if (rows.length >= 50 || rows.filter(row => row.ownerId === ownerId(owner)).length >= 3) invalid("后台成片队列已满，请等待任务完成后再导出", 429);
    const job: Job = { version: 1, taskId, directory, owner, platform: isEnabled(), episode,
      runPath: `exports/render${taskId.replaceAll("-", "")}`, sourceHash, requestHash,
      state: "queued", message: "已提交后台，等待成片处理；可关闭或刷新页面", createdAt: Date.now(), updatedAt: Date.now(), attempt: 0, completed: {} };
    await authorize(job);
    if (!await db.writeRenderTask({ taskId, ownerId: ownerId(owner), workspaceKey: workspaceKey(directory), state: job.state, record: job as unknown as Record<string, unknown>, revision: 1, createdAt: job.createdAt }, 0)) invalid("成片编号已存在，请先核对原任务");
    enqueue(taskId);
    return view(job);
  });
}
export async function status(directory: string, taskId: string, owner?: AuthIdentity) {
  const { job } = await read(taskId);
  assertOwner(job, directory, owner);
  return view(job);
}
export async function list(directory: string, episodeId: string | undefined, owner?: AuthIdentity) {
  const rows = await (await storage()).listRenderTasks({ ownerId: ownerId(owner), workspaceKey: workspaceKey(directory), limit: 1001 });
  if (rows.length > 1000) invalid("成片任务超过1000条，请联系管理员归档历史索引");
  return rows.map(decode).filter(job => job.platform === isEnabled() && (!episodeId || job.episode.id === episodeId)).map(view);
}
export async function cancel(directory: string, taskId: string, owner?: AuthIdentity) {
  const { job } = await read(taskId);
  assertOwner(job, directory, owner);
  const saved = await update(taskId, current => {
    if (!activeStates.has(current.state)) return;
    current.state = active?.id === taskId ? "cancelling" : "cancelled";
    current.message = current.state === "cancelling" ? "正在停止后台成片…" : "后台成片已取消，已产生的文件保留。";
  });
  if (active?.id === taskId && saved.state === "cancelling") active.controller.abort();
  return view(saved);
}
