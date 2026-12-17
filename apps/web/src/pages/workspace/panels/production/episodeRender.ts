import http from "@/lib/http";
import type useWorkspaceFiles from "@/lib/workspaceFiles";
import type { RenderEpisode, RenderResult, RenderTask } from "@toonflow/ffmpeg/episode";
export { episodeLegacySnapshot, episodeSnapshot, episodeSizes, episodeSubtitles, probeEpisodeMedia } from "@toonflow/ffmpeg/episode";
export type { RenderTask } from "@toonflow/ffmpeg/episode";

export function listEpisodeRenders(directory: string, episodeId?: string, signal?: AbortSignal) {
  return http<RenderTask[]>({ method: "POST", url: "/api/production/render/list", data: { directory, episodeId }, signal });
}
export function cancelEpisodeRender(directory: string, taskId: string) {
  return http<RenderTask>({ method: "POST", url: "/api/production/render/cancel", data: { directory, taskId } });
}
export function startEpisodeRender(directory: string, episode: RenderEpisode, taskId: string) {
  // 提交不绑定页面生命周期；响应丢失时用原编号复查，不能把页面断开解释为取消后台作业。
  return http<RenderTask>({ method: "POST", url: "/api/production/render/start", data: { directory, episode, taskId } });
}
export function getEpisodeRender(directory: string, taskId: string, signal?: AbortSignal) {
  return http<RenderTask>({ method: "POST", url: "/api/production/render/status", data: { directory, taskId }, signal });
}
export async function renderEpisode(options: {
  episode: RenderEpisode; directory: string; files: ReturnType<typeof useWorkspaceFiles>; signal: AbortSignal;
  onProgress: (message: string) => void; onPrepared?: (path: string) => Promise<void>; existingRunPath?: string;
}): Promise<RenderResult> {
  const { directory, signal, onProgress } = options;
  signal.throwIfAborted();
  let taskId: string = crypto.randomUUID();
  if (options.existingRunPath) {
    const match = options.existingRunPath.match(/^exports\/render([a-f0-9]{32})$/);
    if (match) {
      const value = match[1]!;
      const previousId = `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
      try {
        const previous = await getEpisodeRender(directory, previousId, signal);
        if (!["failed", "cancelled"].includes(previous.state)) taskId = previousId;
      } catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
    }
  }
  const path = `exports/render${taskId.replaceAll("-", "")}`;
  if (path !== options.existingRunPath) await options.onPrepared?.(path);
  signal.throwIfAborted();
  let task = await startEpisodeRender(directory, options.episode, taskId);
  while (true) {
    signal.throwIfAborted();
    onProgress(task.message);
    if (task.state === "succeeded" && task.result) return task.result;
    if (["failed", "cancelled"].includes(task.state)) throw new Error(task.message);
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 1500);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    task = await getEpisodeRender(directory, taskId, signal);
  }
}
