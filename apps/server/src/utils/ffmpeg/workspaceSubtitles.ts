import { readFile, stat } from "@toonflow/file";
import { relative, resolve } from "node:path";
import type { BrowserFfmpegRequest } from "@toonflow/ffmpeg";
import { resolveWorkspacePath } from "@/utils/workspace/files";

function invalid(): never {
  throw Object.assign(new Error("字幕须为项目内的纯文本 SRT，最多 1 MB；只支持单个视频输出，不能同时设置视频滤镜"), { status: 400 });
}

/** 独立的结构化字幕入口；普通账号仍不能传入带文件 I/O 的原始滤镜。 */
export async function resolveWorkspaceSubtitles(cwd: string, request: BrowserFfmpegRequest) {
  const subtitles = request.options.subtitles;
  if (!subtitles) return;
  // ACT: 导出器使用 ASCII 相对路径，避免把任意文件名插入 FFmpeg 的滤镜表达式。
  if (!/^[a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)*\.srt$/.test(subtitles.path)
    || !Number.isInteger(subtitles.fontSize) || subtitles.fontSize < 12 || subtitles.fontSize > 36
    || !["save", "saveToFile", "run"].includes(request.operation.method)
    || request.calls.some(call => /filter|noVideo/i.test(call.method))
    || request.calls.filter(call => ["output", "addOutput"].includes(call.method)).length + (request.operation.method === "run" ? 0 : 1) !== 1) return invalid();
  const path = (await resolveWorkspacePath(cwd, subtitles.path)).path;
  const outputs = request.calls.filter(call => ["output", "addOutput"].includes(call.method)).map(call => call.args[0]);
  if (request.operation.method !== "run") outputs.push(request.operation.args[0]);
  for (const output of outputs) {
    if (typeof output !== "string") return invalid();
    const target = (await resolveWorkspacePath(cwd, relative(cwd, resolve(cwd, output)))).path;
    if (process.platform === "win32" ? target.toLowerCase() === path.toLowerCase() : target === path) return invalid();
  }
  return path;
}

export async function applyWorkspaceSubtitles(request: BrowserFfmpegRequest, path: string) {
  const subtitles = request.options.subtitles!;
  const size = (await stat(path)).size;
  if (!size || size > 1024 * 1024) return invalid();
  const content = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)).replace(/\r\n/g, "\n").trim();
  const cues = content.split(/\n\s*\n/);
  let previousEnd = 0;
  function milliseconds(value: string) {
    const [hours, minutes, seconds, millis] = value.split(/[:,]/).map(Number);
    if (minutes! > 59 || seconds! > 59) return invalid();
    return ((hours! * 60 + minutes!) * 60 + seconds!) * 1000 + millis!;
  }
  for (const [index, cue] of cues.entries()) {
    const match = cue.match(/^(\d+)\n(\d{2,}:\d{2}:\d{2},\d{3}) --> (\d{2,}:\d{2}:\d{2},\d{3})\n([^\x00-\x08\x0b-\x1f<>{}\\]+)$/);
    if (!match || Number(match[1]) !== index + 1 || match[4]!.length > 2000) return invalid();
    const start = milliseconds(match[2]!);
    const end = milliseconds(match[3]!);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < previousEnd || end <= start) return invalid();
    previousEnd = end;
  }
  const { subtitles: _subtitles, ...options } = request.options;
  return { ...request, options, calls: [...request.calls, { method: "videoFilters", args: [
    `subtitles=filename=${subtitles.path}:force_style='FontName=Microsoft YaHei,FontSize=${subtitles.fontSize},Alignment=2,MarginV=16,Outline=1,Shadow=0'`,
  ] }] };
}
