import type { BrowserFfmpegCommand, BrowserFfmpegFactory } from "./browserTypes";
import type { FfprobeData } from "./types";

export type ProductionCaption = { id: string; start: number; end: number; text: string };
export type ShotEdit = {
  videoPath: string; videoStart: number; duration: number;
  voicePath: string; voiceStart: number; voiceDuration: number; voiceOffset: number;
  originalVolume: number; voiceVolume: number; captions: ProductionCaption[];
};
export type RenderResult = { videoPath: string; subtitlesPath: string; createdAt: string; duration: number; sourceHash: string };
export type EpisodeAssembly = {
  size: "portrait" | "landscape" | "square"; musicPath: string; musicStart: number; musicVolume: number;
  burnSubtitles: boolean; fontSize: number; latest?: RenderResult;
};
type NodeReference = { canvasPath: string; nodeId: string };
export type RenderEpisode = {
  id: string; name: string;
  shots: { id: string; name: string; video: NodeReference | null; voice?: NodeReference | null; edit?: ShotEdit }[];
  assembly?: EpisodeAssembly;
};
export type RenderTask = {
  taskId: string; episodeId: string; name: string; runPath: string; sourceHash: string;
  state: "queued" | "running" | "cancelling" | "cancelled" | "failed" | "succeeded";
  message: string; createdAt: number; updatedAt: number; attempt: number; completedSteps: number; result?: RenderResult;
};

const frameRate = 24;
export const episodeSizes = { portrait: [720, 1280], landscape: [1280, 720], square: [720, 720] } as const;
export function emptyShotEdit(): ShotEdit {
  return { videoPath: "", videoStart: 0, duration: 5, voicePath: "", voiceStart: 0, voiceDuration: 0, voiceOffset: 0, originalVolume: 0, voiceVolume: 1, captions: [] };
}
export function emptyEpisodeAssembly(): EpisodeAssembly {
  return { size: "portrait", musicPath: "", musicStart: 0, musicVolume: 0.15, burnSubtitles: true, fontSize: 18 };
}
export function episodeLegacySnapshot(episode: RenderEpisode) {
  const { latest: _latest, ...assembly } = episode.assembly ?? emptyEpisodeAssembly();
  return JSON.stringify({ name: episode.name, assembly, shots: episode.shots.map(shot => ({ id: shot.id, video: shot.video, voice: shot.voice, edit: shot.edit ?? emptyShotEdit() })) });
}
export function episodeSnapshot(episode: RenderEpisode) {
  const { latest: _latest, ...assembly } = episode.assembly ?? emptyEpisodeAssembly();
  const reference = (value: NodeReference | null | undefined) => value ? { canvasPath: value.canvasPath, nodeId: value.nodeId } : value;
  return JSON.stringify({ name: episode.name, assembly: { ...emptyEpisodeAssembly(), ...assembly }, shots: episode.shots.map(shot => ({
    id: shot.id, video: reference(shot.video), voice: reference(shot.voice), edit: {
      ...emptyShotEdit(), ...shot.edit,
      captions: (shot.edit?.captions ?? []).map(cue => ({ id: cue.id, start: cue.start, end: cue.end, text: cue.text })),
    },
  })) });
}

export async function probeEpisodeMedia(ffmpeg: BrowserFfmpegFactory, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const command = ffmpeg(path);
  const cancel = () => command.kill();
  signal.addEventListener("abort", cancel, { once: true });
  return new Promise<FfprobeData>((resolve, reject) => command.ffprobe((error, result) => {
    if (signal.aborted) reject(signal.reason);
    else if (error) reject(error);
    else resolve(result);
  })).finally(() => signal.removeEventListener("abort", cancel));
}

export function runEpisodeCommand(command: BrowserFfmpegCommand, signal: AbortSignal) {
  signal.throwIfAborted();
  const cancel = () => command.kill();
  signal.addEventListener("abort", cancel, { once: true });
  return new Promise<void>((resolve, reject) => {
    command.on("start", () => { if (signal.aborted) command.kill(); });
    command.on("error", error => reject(signal.aborted ? signal.reason : error));
    command.on("end", () => signal.aborted ? reject(signal.reason) : resolve());
    command.run();
  }).finally(() => signal.removeEventListener("abort", cancel));
}

function timestamp(milliseconds: number) {
  const value = Math.round(milliseconds);
  return `${String(Math.floor(value / 3600000)).padStart(2, "0")}:${String(Math.floor(value / 60000) % 60).padStart(2, "0")}:${String(Math.floor(value / 1000) % 60).padStart(2, "0")},${String(value % 1000).padStart(3, "0")}`;
}

export function episodeSubtitles(episode: RenderEpisode) {
  const cues: { start: number; end: number; text: string }[] = [];
  let offset = 0;
  for (const shot of episode.shots) {
    const edit = shot.edit ?? emptyShotEdit();
    const duration = Math.round(edit.duration * frameRate) / frameRate;
    let end = 0;
    for (const cue of [...edit.captions].sort((left, right) => left.start - right.start)) {
      const text = cue.text.replace(/\r\n/g, "\n").replace(/\n{2,}/g, "\n").trim();
      if (!text || text.length > 2000 || /[\x00-\x08\x0b-\x1f<>{}\\]/.test(text)) throw new Error(`${shot.name}：字幕须填写纯文本，不支持 HTML 或样式标记`);
      if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < end || cue.end <= cue.start || cue.end > duration
        || Math.round(cue.end * 1000) <= Math.round(cue.start * 1000)) throw new Error(`${shot.name}：字幕时间须在镜头内，且不能重叠`);
      cues.push({ start: offset + cue.start * 1000, end: offset + cue.end * 1000, text });
      end = cue.end;
    }
    offset += duration * 1000;
  }
  return cues.map((cue, index) => `${index + 1}\n${timestamp(cue.start)} --> ${timestamp(cue.end)}\n${cue.text}\n`).join("\n");
}

