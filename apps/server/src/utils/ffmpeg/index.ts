import { t, translateError, translateMessage } from "@/lib/i18n";
import { dirname, join } from "node:path";
import { build, createFfmpeg, downloadSources, executeFfmpegInWorker, getToolStatus, installFfmpeg, target } from "@toonflow/ffmpeg";
import type { BrowserFfmpegRequest, DownloadState, FfmpegMode, FfmpegRemoteEvent, SourceId } from "@toonflow/ffmpeg";
import conf from "@/utils/conf";
import { getRuntimePlatform } from "@/lib/platform";
import { currentIdentity } from "@/utils/multiTenant/context";
import { lockWorkspaceFiles } from "@/utils/workspace/files";
import { protectFfmpegInputs, validateWorkspaceFfmpeg } from "./tenantPolicy";
import { applyWorkspaceSubtitles, resolveWorkspaceSubtitles } from "./workspaceSubtitles";

export { validateWorkspaceFfmpeg } from "./tenantPolicy";

const directory = join(dirname(conf.path), "ffmpeg", target);
let download: DownloadState = { phase: "idle", received: 0 };
let downloadError: unknown;
// ACT: 沿用 server 单进程模型，每次只下载一套程序；不持久化运行中的任务。
let controller: AbortController | undefined;
const requiredListeners = new Set<() => void>();

export function onRequired(listener: () => void) {
  requiredListeners.add(listener);
  return () => { requiredListeners.delete(listener); };
}

export async function prepareWorkspaceFfmpeg(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { tools } = await getStatus();
  signal?.throwIfAborted();
  if (!tools.ffmpeg.path || tools.ffmpeg.error || !tools.ffprobe.path || tools.ffprobe.error) {
    for (const listener of requiredListeners) listener();
    throw Object.assign(new Error("当前操作需要 FFmpeg，请在插件市场下载安装或配置可用版本后重试。"), {
      name: "FfmpegRequiredError", code: "FFMPEG_REQUIRED", status: 424,
    });
  }
  return { ffmpeg: tools.ffmpeg.path, ffprobe: tools.ffprobe.path };
}

export async function createWorkspaceFfmpeg(cwd: string, signal?: AbortSignal) {
  if (currentIdentity()?.role === "user") throw Object.assign(new Error("普通账号须使用受控媒体处理入口"), { status: 403 });
  const paths = await prepareWorkspaceFfmpeg(signal);
  const ffmpeg = createFfmpeg(cwd);
  ffmpeg.setFfmpegPath(paths.ffmpeg);
  ffmpeg.setFfprobePath(paths.ffprobe);
  return ffmpeg;
}

export async function executeWorkspaceFfmpeg(
  cwd: string,
  request: BrowserFfmpegRequest,
  emit: (event: FfmpegRemoteEvent) => void,
  signal = new AbortController().signal,
  paths?: Awaited<ReturnType<typeof prepareWorkspaceFfmpeg>>,
  beforeExecute?: () => Promise<void>,
) {
  const restricted = currentIdentity()?.role === "user";
  if (restricted) request = await protectFfmpegInputs(await validateWorkspaceFfmpeg(cwd, request));
  const subtitlePath = await resolveWorkspaceSubtitles(cwd, request);
  const tools = paths ?? await prepareWorkspaceFfmpeg(signal);
  const files = restricted ? request.calls.filter(call => ["input", "output"].includes(call.method)).map(call => call.args[0] as string) : [];
  if (restricted && request.operation.method === "save") files.push(request.operation.args[0] as string);
  if (subtitlePath) files.push(subtitlePath);
  const release = lockWorkspaceFiles(files);
  try {
    await beforeExecute?.();
    signal.throwIfAborted();
    if (subtitlePath) request = await applyWorkspaceSubtitles(request, subtitlePath);
    const publish = restricted ? (event: FfmpegRemoteEvent) => {
      const replacements = [[tools.ffmpeg, "ffmpeg"], [tools.ffprobe, "ffprobe"], [cwd, "."]];
      const sanitize = (value: unknown): unknown => typeof value === "string"
        ? replacements.reduce((content, [path, label]) => content.replaceAll(path!, label!), value)
        : Array.isArray(value) ? value.map(sanitize)
        : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item)])) : value;
      emit({ ...event, args: event.args.map(sanitize) });
    } : emit;
    await executeFfmpegInWorker(cwd, tools, request, publish, signal);
  } finally { release(); }
}

export function getProgress() {
  return download.error ? { ...download, error: translateError(downloadError ?? download.error) } : download;
}

export async function getStatus() {
  const raw = conf.get("settings", {}).ffmpeg;
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const mode: FfmpegMode = value.mode === "download" || value.mode === "system" ? value.mode : "auto";
  const source = downloadSources.find(item => item.id === value.source)?.id ?? "npmmirror";
  const tools = await getToolStatus(directory, mode, translateError);
  return {
    platform: getRuntimePlatform().os,
    arch: process.arch,
    target,
    supported: Boolean(build),
    directory,
    version: build?.version ?? "",
    sources: downloadSources.map(({ id, label, description, available, homepage }) => ({ id, label: translateMessage(label), description: translateMessage(description), available, homepage })),
    config: { mode, source },
    tools: { ffmpeg: { ...tools.ffmpeg, error: tools.ffmpeg.error ? translateMessage(tools.ffmpeg.error) : null },
      ffprobe: { ...tools.ffprobe, error: tools.ffprobe.error ? translateMessage(tools.ffprobe.error) : null } },
    download: getProgress(),
  };
}

export function startDownload(source: SourceId) {
  if (controller) throw Object.assign(new Error("正在下载，请等待完成或取消后再试"), { status: 409 });
  if (!downloadSources.some(item => item.id === source && item.available)) throw Object.assign(new Error("此下载源暂不可用，请选择其他下载源"), { status: 400 });
  if (!build) throw Object.assign(new Error(t`暂不支持自动下载 ${target} 版本`), { status: 400 });
  const active = new AbortController();
  controller = active;
  download = { phase: "downloading", received: 0 };
  downloadError = undefined;
  void installFfmpeg(directory, source, active.signal, state => { download = state; }).then(() => {
    download = { phase: "completed", received: 0 };
  }).catch((error: unknown) => {
    downloadError = error;
    download = active.signal.aborted
      ? { phase: "cancelled", received: 0 }
      : { phase: "error", received: 0, error: error instanceof Error ? error.message : String(error) };
  }).finally(() => { controller = undefined; });
  return getProgress();
}

export function cancelDownload() {
  if (download.phase !== "installing") controller?.abort();
  return getProgress();
}
