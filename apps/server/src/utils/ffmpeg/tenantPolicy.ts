import { open, readdir, stat } from "@toonflow/file";
import { dirname, relative, resolve } from "node:path";
import type { BrowserFfmpegRequest } from "@toonflow/ffmpeg";
import { isWithin, resolveWorkspacePath } from "@/utils/workspace/files";
import { currentIdentity } from "@/utils/multiTenant/context";
import { resolveWorkspaceSubtitles } from "./workspaceSubtitles";

const mediaFormats = "matroska,webm,avi,asf,mpeg,mpegts,ogg,wav,aiff,mp3,aac,flac,amr,ape,wv,tta,au,caf,tiff_pipe,png_pipe,jpeg_pipe,jpegls_pipe,jpegxl_pipe,webp_pipe,bmp_pipe,gif,apng,ico,s16le,s24le,s32le,f32le,f64le,s16be,s24be,s32be,f32be,u8";
const outputFormats = new Set(["mp4", "mov", "ipod", "matroska", "webm", "wav", "mp3", "flac", "aac", "adts", "ogg", "image2", "rawvideo", "segment"]);
const filters = new Set(["scale", "pad", "crop", "fps", "format", "setpts", "asetpts", "trim", "atrim", "concat", "atempo", "volume", "aresample", "aformat", "amix", "amerge", "apad", "adelay", "alimiter", "hstack", "vstack", "overlay", "setsar", "setdar", "transpose", "hflip", "vflip", "fade", "afade", "eq", "split", "asplit", "null", "anull", "showinfo"]);
const aliases: Record<string, string> = {};
for (const [name, names] of Object.entries({
  input: ["input", "addInput", "mergeAdd"], output: ["output", "addOutput"],
  inputOptions: ["inputOptions", "inputOption", "addInputOption", "addInputOptions", "withInputOption", "withInputOptions"],
  outputOptions: ["outputOptions", "outputOption", "addOutputOption", "addOutputOptions", "addOption", "addOptions", "withOutputOption", "withOutputOptions", "withOption", "withOptions"],
  inputFormat: ["inputFormat", "withInputFormat", "fromFormat"], format: ["format", "toFormat", "outputFormat", "withOutputFormat"],
  videoFilters: ["videoFilters", "videoFilter", "withVideoFilter", "withVideoFilters"],
  audioFilters: ["audioFilters", "audioFilter", "withAudioFilter", "withAudioFilters"], complexFilter: ["complexFilter", "filterGraph"],
  videoCodec: ["videoCodec", "withVideoCodec"], audioCodec: ["audioCodec", "withAudioCodec"],
  noAudio: ["noAudio", "withNoAudio"], noVideo: ["noVideo", "withNoVideo"],
  seekInput: ["seekInput", "setStartTime"], seek: ["seek", "seekOutput"], duration: ["duration", "withDuration", "setDuration"],
  frames: ["frames", "takeFrames", "withFrames"], size: ["size", "withSize", "setSize"],
  fps: ["fps", "FPS", "withFps", "withFPS", "withOutputFps", "withOutputFPS", "withFpsOutput", "withFPSOutput", "outputFPS", "outputFps", "fpsOutput", "FPSOutput"],
  inputFPS: ["inputFPS", "inputFps", "withInputFps", "withInputFPS", "withFpsInput", "withFPSInput", "fpsInput", "FPSInput"],
  audioBitrate: ["audioBitrate", "withAudioBitrate"], audioChannels: ["audioChannels", "withAudioChannels"],
  audioFrequency: ["audioFrequency", "withAudioFrequency"], audioQuality: ["audioQuality", "withAudioQuality"],
  videoBitrate: ["videoBitrate", "withVideoBitrate"], map: ["map"],
})) for (const alias of names) aliases[alias] = name;

function denied(): never {
  throw Object.assign(new Error("此媒体操作不在平台允许范围内，请使用项目内文件及受支持的编解码参数和滤镜"), { status: 403 });
}

function text(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 8192 || /[\x00-\x1f]/.test(value)) return denied();
  return value;
}

function filterGraph(value: unknown) {
  const graph = (Array.isArray(value) ? value : [value]).map(text).join(",");
  if (graph.length > 16384 || /[^a-zA-Z0-9_:.=+*/%() ,;\[\]-]/.test(graph)) return denied();
  for (const part of graph.split(/[;,]/)) {
    const name = part.trim().replace(/^(?:\[[\w:]+\])*/, "").match(/^([a-z][a-z0-9_]*)(?:=|\[|$)/)?.[1];
    if (!name || !filters.has(name)) return denied();
  }
}

function optionArguments(args: unknown[], input: boolean): string[] {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  // 与 fluent 的单字符串选项一致；明确拆成 argv 后校验并执行，避免校验和执行对空格理解不同。
  const parts = values.flatMap(value => text(value).trim().split(/\s+/));
  if (parts.length > 256 || parts.length % 2) return denied();
  for (let index = 0; index < parts.length; index += 2) {
    const key = parts[index]!;
    const value = parts[index + 1]!;
    if (input) {
      if (key === "-f" && /^(s16le|s24le|s32le|f32le|f64le|s16be|s24be|s32be|f32be|u8|jpeg_pipe|png_pipe|webp_pipe)$/.test(value)) continue;
      if (key === "-ch_layout" && /^(?:[1-9]|[12]\d|3[0-2])C$/.test(value)) continue;
      if (["-sample_rate", "-channels", "-ss", "-t", "-framerate"].includes(key) && /^\d+(?:\.\d+)?$/.test(value)) continue;
      return denied();
    }
    if (key === "-map" && /^(?:\d+(?::[avAV])?(?::\d+)?\??|\[[\w]+\])$/.test(value)) continue;
    if (["-c:v", "-c:a"].includes(key) && /^(copy|libx264|libx265|libvpx-vp9|libopus|libmp3lame|aac|flac|png|mjpeg|rawvideo|pcm_s16le)$/.test(value)) continue;
    if (["-crf", "-q:v", "-q:a", "-b:a", "-b:v", "-ar", "-ac", "-r", "-t", "-ss", "-frames:v", "-threads", "-segment_time", "-reset_timestamps"].includes(key) && /^\d+(?:\.\d+)?[kKmM]?$/.test(value)) continue;
    if (key === "-pix_fmt" && /^(yuv420p|yuv422p|yuv444p|rgb24|rgba|gray)$/.test(value)) continue;
    if (key === "-preset" && /^(ultrafast|superfast|veryfast|faster|fast|medium|slow|slower|veryslow)$/.test(value)) continue;
    if (key === "-movflags" && value === "+faststart") continue;
    if (key === "-fps_mode" && /^(passthrough|cfr|vfr|auto)$/.test(value)) continue;
    if (key === "-segment_format" && /^(rawvideo|mp4|matroska)$/.test(value)) continue;
    if (key === "-loglevel" && /^(quiet|error|warning|info)$/.test(value)) continue;
    if (["-vf", "-af", "-filter_complex"].includes(key)) { filterGraph(value); continue; }
    return denied();
  }
  return parts;
}

/** 仅普通账号走受限文件处理协议；HTTP 和 Agent 共用，不能通过工具参数恢复原始进程能力。 */
export async function validateWorkspaceFfmpeg(cwd: string, request: BrowserFfmpegRequest): Promise<BrowserFfmpegRequest> {
  await resolveWorkspaceSubtitles(cwd, request);
  if (currentIdentity()?.role !== "user") return request;
  if (request.calls.length > 256 || request.options.niceness !== undefined || request.options.priority !== undefined) return denied();
  if (request.options.cwd !== undefined && resolve(cwd, request.options.cwd) !== cwd) return denied();
  const inputPaths: string[] = [];
  const outputPaths: string[] = [];
  async function filePath(value: unknown, output = false) {
    const path = text(value);
    const absolute = resolve(cwd, path);
    if (!isWithin(cwd, absolute) || absolute === cwd || /^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return denied();
    if (path.includes("%") && (!output || /%(?!0?[1-9]?d)/.test(path) || dirname(path).includes("%"))) return denied();
    const target = (await resolveWorkspacePath(cwd, relative(cwd, absolute))).path;
    if (output && path.includes("%") && (await readdir(dirname(target), { withFileTypes: true })).some(entry => entry.isSymbolicLink())) return denied();
    if (!output && !(await stat(target)).isFile()) return denied();
    (output ? outputPaths : inputPaths).push(target);
    return target;
  }
  const calls: BrowserFfmpegRequest["calls"] = [];
  if (request.options.source) calls.push({ method: "input", args: [await filePath(request.options.source)] });
  for (const call of request.calls) {
    const method = Object.hasOwn(aliases, call.method) ? aliases[call.method] : undefined;
    if (!method || call.undefinedArgs?.length || call.args.length > 16) return denied();
    let args = call.args;
    if (method === "input" || method === "output") {
      if (args.length !== 1) return denied();
      args = [await filePath(args[0], method === "output")];
    } else if (method === "inputOptions" || method === "outputOptions") args = [optionArguments(args, method === "inputOptions")];
    else if (["videoFilters", "audioFilters", "complexFilter"].includes(method)) {
      if (args.length !== 1) return denied();
      filterGraph(args[0]);
    } else if (["noAudio", "noVideo"].includes(method)) { if (args.length) return denied(); }
    else {
      if (args.length !== 1) return denied();
      const value = String(args[0]);
      if (method === "format") { if (!outputFormats.has(value)) return denied(); }
      else if (method === "inputFormat") { if (!mediaFormats.split(",").includes(value)) return denied(); }
      else if (["videoCodec", "audioCodec"].includes(method)) {
        if (!/^(copy|libx264|libx265|libvpx-vp9|libopus|libmp3lame|aac|flac|png|mjpeg|rawvideo|pcm_s16le)$/.test(value)) return denied();
      } else if (method === "size") { if (!/^\d{1,5}x\d{1,5}$/.test(value)) return denied(); }
      else if (method === "map") { if (!/^(\d+(?::[avAV])?(?::\d+)?\??|\[[\w]+\])$/.test(value)) return denied(); }
      else if (!/^\d+(?:\.\d+)?[kKmM]?$/.test(value)) return denied();
    }
    calls.push({ method, args });
  }
  let operation = request.operation;
  if (operation.undefinedArgs?.length) return denied();
  if (["save", "saveToFile"].includes(operation.method)) {
    if (operation.args.length !== 1) return denied();
    operation = { method: "save", args: [await filePath(operation.args[0], true)] };
  } else if (operation.method === "ffprobe") {
    if (inputPaths.length !== 1 || operation.args.length > 1) return denied();
    const value = operation.args[0];
    if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !["options", "json"].includes(key)))) return denied();
    const options = (value as { options?: unknown } | undefined)?.options ?? [];
    if (!Array.isArray(options)) return denied();
    operation = { method: "ffprobe", args: [{ options: optionArguments([options], true), json: true }] };
  } else if (!["run", "prepare", "cancel", "availableFilters", "getAvailableFilters", "availableCodecs", "getAvailableCodecs", "availableEncoders", "getAvailableEncoders", "availableFormats", "getAvailableFormats"].includes(operation.method) || operation.args.length) return denied();
  if (outputPaths.some(path => inputPaths.some(input => process.platform === "win32" ? path.toLowerCase() === input.toLowerCase() : path === input))) return denied();
  // ACT: 当前仅开放自包含文件和无间接 I/O 的滤镜，每次最多十分钟；任意参数需另行引入进程隔离后开放。
  return { ...request, directory: cwd, options: { cwd, stdoutLines: Math.min(request.options.stdoutLines ?? 100, 1000), timeout: Math.min(request.options.timeout || 600, 600), subtitles: request.options.subtitles }, calls, operation };
}

export async function protectFfmpegInputs(request: BrowserFfmpegRequest): Promise<BrowserFfmpegRequest> {
  const calls: BrowserFfmpegRequest["calls"] = [];
  let inputOptions: string[] = [];
  let currentInput = -1;
  for (const call of request.calls) {
    if (call.method === "input") {
      const file = await open(call.args[0] as string, "r");
      const header = Buffer.alloc(12);
      try { await file.read(header, 0, header.length, 0); }
      finally { await file.close(); }
      const mov = ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(header.toString("ascii", 4, 8));
      inputOptions = ["-protocol_whitelist", "file", "-format_whitelist", mov ? "mov" : mediaFormats,
        ...(mov ? ["-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0"] : [])];
      calls.push(call, { method: "inputOptions", args: [inputOptions] });
      currentInput = calls.length - 1;
    } else if (call.method === "inputOptions" || call.method === "inputFormat") {
      if (currentInput < 0) return denied();
      calls.splice(currentInput, 0, call);
      currentInput++;
    } else calls.push(call);
  }
  const operation = request.operation.method === "ffprobe"
    ? { method: "ffprobe", args: [{ options: [...(request.operation.args[0] as { options: string[] }).options, ...inputOptions], json: true }] }
    : request.operation;
  return { ...request, calls, operation };
}
