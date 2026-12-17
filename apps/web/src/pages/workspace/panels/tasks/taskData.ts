import { listEpisodeRenders } from "../production/episodeRender";
import type useWorkspaceFiles from "@/lib/workspaceFiles";

export type TaskMedia = { path: string; mimeType: string; mediaType: "image" | "video" | "audio" };
export type MediaTask = {
  taskId: string;
  state: "running" | "interrupted" | "succeeded" | "failed" | "cancelled";
  active: boolean;
  resumable: boolean;
  mediaType?: TaskMedia["mediaType"];
  modelId?: string;
  nodeId?: string;
  canvasPath?: string;
  createdAt: number;
  updatedAt: number;
  stage: string;
  message?: string;
  result?: { code: number; data: TaskMedia[] | null; message: string };
  charge?: { requestId: string; status: "reserved" | "settled" | "released" | "unavailable"; amount?: string; currency?: string };
};
export type TaskPage = {
  items: MediaTask[]; total: number; page: number; pageSize: number; unreadable: number;
  limits: { perUser: number | null; platform: number };
};
export type ExportTask = {
  path: string; name: string; createdAt: string; state: "queued" | "running" | "cancelling" | "succeeded" | "failed" | "cancelled" | "unknown"; taskId?: string;
  message: string; outputs: TaskMedia[];
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("成片记录格式无效");
  return value as Record<string, unknown>;
}

export async function readExportTasks(files: ReturnType<typeof useWorkspaceFiles>, directory: string, signal: AbortSignal, cached?: ExportTask[]) {
  const tasks = await listEpisodeRenders(directory, undefined, signal);
  const current: ExportTask[] = tasks.map(task => ({
    taskId: task.taskId, path: task.runPath, name: task.name, createdAt: new Date(task.createdAt).toISOString(), state: task.state,
    message: task.message, outputs: task.result && task.state === "succeeded" ? [
      { path: task.result.videoPath, mimeType: "video/mp4", mediaType: "video" },
      ...(task.result.subtitlesPath ? [{ path: task.result.subtitlesPath, mimeType: "application/x-subrip", mediaType: "video" as const }] : []),
    ] : [],
  }));
  if (cached) return [...current, ...cached.filter(item => !item.taskId)].sort((left, right) => (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0));
  let entries;
  try { entries = (await files.list("exports", signal)).entries; }
  catch (error) { if ((error as { response?: { status?: number } }).response?.status === 404) return current; throw error; }
  const folders = entries.filter(entry => entry.type === "directory" && /^render[a-f0-9]{32}$/.test(entry.name));
  if (folders.length > 1000) throw new Error("成片导出记录超过 1000 条，请联系管理员建立历史索引");
  const items: ExportTask[] = [...current];
  // ACT: 旧文件记录只在首次进入或手动刷新时扫描；后台任务沿数据库状态轮询。
  for (const folder of folders) {
    if (current.some(task => task.path === folder.path)) continue;
    signal.throwIfAborted();
    const entry: ExportTask = { path: folder.path, name: folder.name, createdAt: "", state: "unknown", message: "未找到完成记录，请回制作页核对。刷新或中断不会自动续作。", outputs: [] };
    try {
      const children = (await files.list(folder.path, signal)).entries;
      if (children.some(child => child.name === "renderPlan.json")) {
        const plan = object(JSON.parse(await files.readText(`${folder.path}/renderPlan.json`, 8 * 1024 * 1024 + 1, signal)));
        const episode = object(plan.episode);
        if (typeof episode.name === "string") entry.name = episode.name.slice(0, 120);
        if (typeof plan.createdAt === "string" && Number.isFinite(Date.parse(plan.createdAt))) entry.createdAt = plan.createdAt;
      }
      if (children.some(child => child.name === "renderStatus.json")) {
        const status = object(JSON.parse(await files.readText(`${folder.path}/renderStatus.json`, 16385, signal)));
        if (status.state === "failed" || status.state === "cancelled") {
          entry.state = status.state;
          entry.message = typeof status.message === "string" ? status.message.slice(0, 2000) : "处理未完成";
        }
      }
      if (children.some(child => child.name === "renderResult.json")) {
        const result = object(JSON.parse(await files.readText(`${folder.path}/renderResult.json`, 16385, signal)));
        if (result.videoPath !== `${folder.path}/film.mp4` || !children.some(child => child.name === "film.mp4")
          || result.subtitlesPath !== "" && result.subtitlesPath !== `${folder.path}/captions.srt`) throw new Error("成片完成记录与导出目录不一致");
        entry.state = "succeeded";
        entry.message = "成片已导出";
        entry.outputs.push({ path: result.videoPath, mimeType: "video/mp4", mediaType: "video" });
        if (result.subtitlesPath && children.some(child => child.name === "captions.srt")) {
          entry.outputs.push({ path: result.subtitlesPath, mimeType: "application/x-subrip", mediaType: "video" });
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      entry.state = "unknown";
      entry.message = error instanceof Error ? error.message : "导出记录暂不可读，请保留文件并核对";
      entry.outputs = [];
    }
    items.push(entry);
  }
  return items.sort((left, right) => (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0));
}
