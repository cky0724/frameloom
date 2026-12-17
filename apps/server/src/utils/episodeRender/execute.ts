import type { BrowserFfmpegCommand, BrowserFfmpegFactory } from "@toonflow/ffmpeg/client";
import type { FfprobeData } from "@toonflow/ffmpeg/types";
import { emptyEpisodeAssembly, emptyShotEdit, episodeSizes, episodeSubtitles, probeEpisodeMedia } from "@toonflow/ffmpeg/episode";
import type { RenderEpisode, RenderResult } from "@toonflow/ffmpeg/episode";

type Clip = { path: string; duration: number };
const frameRate = 24;
function streamDuration(data: FfprobeData, kind: "video" | "audio", source: string) {
  const stream = data.streams.find(stream => stream.codec_type === kind && !stream.disposition?.attached_pic);
  const duration = Number(stream?.duration ?? data.format.duration);
  if (!stream || !Number.isFinite(duration) || duration <= 0) throw new Error(`${source}：文件没有可用的${kind === "video" ? "视频" : "音频"}轨道或时长无效`);
  return { stream, duration };
}

function silenceWave() {
  const buffer = new ArrayBuffer(44 + 48000 * 2);
  const view = new DataView(buffer);
  for (const [offset, value] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]] as const) {
    [...value].forEach((letter, index) => view.setUint8(offset + index, letter.charCodeAt(0)));
  }
  for (const [offset, value] of [[4, buffer.byteLength - 8], [16, 16], [24, 48000], [28, 96000], [40, buffer.byteLength - 44]]) view.setUint32(offset!, value!, true);
  for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) view.setUint16(offset!, value!, true);
  return buffer;
}

export async function executeEpisodeRender(options: {
  episode: RenderEpisode; ffmpeg: BrowserFfmpegFactory; runPath: string; signal: AbortSignal;
  report: (message: string) => Promise<void>;
  write: (path: string, content: string | Uint8Array) => Promise<void>;
  step: (key: string, build: (path: string) => BrowserFfmpegCommand) => Promise<string>;
  publish: (path: string, subtitlesPath: string, duration: number) => Promise<RenderResult>;
}) {
  const { ffmpeg, runPath, signal, report, step } = options;
  // 固定整个导出快照；界面、项目和画布后续变化不替换正在处理的素材。
  const episode = JSON.parse(JSON.stringify(options.episode)) as RenderEpisode;
  const assembly = episode.assembly ?? emptyEpisodeAssembly();
  if (!episode.shots.length) throw new Error("请至少添加一个镜头再导出");
  const total = episode.shots.reduce((sum, shot) => sum + Math.round((shot.edit ?? emptyShotEdit()).duration * frameRate) / frameRate, 0);
  if (!Number.isFinite(total) || total <= 0) throw new Error("成片总时长无效");
  const subtitles = episodeSubtitles(episode);
  await report("检查视频、配音与背景音乐…");
  const cache = new Map<string, FfprobeData>();
  async function probe(path: string, source: string) {
    if (!path || /[\\:\x00-\x1f]/.test(path) || path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === "..")) throw new Error(`${source}：请使用当前项目内的素材文件`);
    let data = cache.get(path);
    if (!data) {
      try {
        data = await probeEpisodeMedia(ffmpeg, path, signal);
      } catch (error) {
        signal.throwIfAborted();
        const reason = error instanceof Error ? `：${error.message}` : "";
        throw new Error(`${source}：素材文件无法读取或已失效${reason}`);
      }
      cache.set(path, data);
    }
    return data;
  }
  const sources = [];
  for (const shot of episode.shots) {
    const edit = shot.edit ?? emptyShotEdit();
    if (!edit.videoPath) throw new Error(`${shot.name}：请先关联或上传成片视频`);
    const videoSource = `${shot.name} 视频`;
    const videoData = await probe(edit.videoPath, videoSource);
    const video = streamDuration(videoData, "video", videoSource);
    const duration = Math.round(edit.duration * frameRate) / frameRate;
    if (!Number.isFinite(edit.videoStart) || edit.videoStart < 0 || duration < 0.1 || duration > 600 || edit.videoStart + duration > video.duration + 0.025) throw new Error(`${shot.name}：截取范围超出视频长度（${video.duration.toFixed(3)} 秒）`);
    let voiceDuration = 0;
    if (edit.voicePath) {
      const voiceSource = `${shot.name} 配音`;
      const voice = streamDuration(await probe(edit.voicePath, voiceSource), "audio", voiceSource);
      voiceDuration = edit.voiceDuration || voice.duration - edit.voiceStart;
      if (![edit.voiceStart, edit.voiceOffset, voiceDuration].every(Number.isFinite) || edit.voiceStart < 0 || edit.voiceOffset < 0 || voiceDuration <= 0
        || edit.voiceStart + voiceDuration > voice.duration + 0.025 || edit.voiceOffset + voiceDuration > duration + 0.025) throw new Error(`${shot.name}：配音超出素材或镜头长度，请调整配音截取、开始位置或镜头时长`);
    }
    if (![edit.originalVolume, edit.voiceVolume].every(value => Number.isFinite(value) && value >= 0 && value <= 2)) throw new Error(`${shot.name}：音量须为 0–2`);
    sources.push({ shot, edit, duration, video, videoData, voiceDuration });
  }
  if (assembly.musicPath) {
    const music = streamDuration(await probe(assembly.musicPath, "背景音乐"), "audio", "背景音乐");
    if (!Number.isFinite(assembly.musicStart) || assembly.musicStart < 0 || assembly.musicStart >= music.duration) throw new Error("背景音乐起点超出音频长度");
  }
  if (!Number.isFinite(assembly.musicVolume) || assembly.musicVolume < 0 || assembly.musicVolume > 2 || !episodeSizes[assembly.size]) throw new Error("成片设置无效");
  const [width, height] = episodeSizes[assembly.size];
  await report("准备成片素材…");
  const subtitlesPath = subtitles ? `${runPath}/captions.srt` : "";
  if (subtitlesPath) await options.write(subtitlesPath, subtitles);
  const silencePath = `${runPath}/silence.wav`;
  await options.write(silencePath, new Uint8Array(silenceWave()));
  const clips: Clip[] = [];
  for (const [index, source] of sources.entries()) {
    signal.throwIfAborted();
    await report(`处理镜头 ${index + 1}/${sources.length}：${source.shot.name}`);
    const { edit, duration, video, videoData, voiceDuration } = source;
    let path: string;
    try {
      path = await step(`shot${index + 1}`, path => {
        const command = ffmpeg(edit.videoPath).seekInput(edit.videoStart).input(silencePath);
        const graph = [`[0:${video.stream.index}]trim=duration=${duration},setpts=PTS-STARTPTS,scale=w=${width}:h=${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frameRate},format=yuv420p[v]`,
          `[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[s]`];
        const audio = ["[s]"];
        const original = videoData.streams.find(stream => stream.codec_type === "audio");
        if (original && edit.originalVolume > 0) {
          graph.push(`[0:${original.index}]atrim=duration=${duration},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${edit.originalVolume}[o]`);
          audio.push("[o]");
        }
        if (edit.voicePath) {
          command.input(edit.voicePath).seekInput(edit.voiceStart);
          graph.push(`[2:a:0]atrim=duration=${voiceDuration},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${edit.voiceVolume},adelay=${Math.round(edit.voiceOffset * 1000)}:all=1[d]`);
          audio.push("[d]");
        }
        graph.push(`${audio.join("")}amix=inputs=${audio.length}:duration=longest:normalize=0,alimiter=limit=0.95:level=0,atrim=duration=${duration}[a]`);
        command.complexFilter(graph.join(";")).output(path).duration(duration).videoCodec("libx264").audioCodec("aac").audioBitrate(192).format("mp4")
          .outputOptions("-map", "[v]", "-map", "[a]", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p", "-threads", "2", "-movflags", "+faststart");
        return command;
      });
    } catch (error) {
      signal.throwIfAborted();
      const reason = error instanceof Error ? `：${error.message}` : "";
      throw new Error(`${source.shot.name}：视频处理失败，请检查素材后重试${reason}`);
    }
    clips.push({ path, duration });
  }
  let merged = clips;
  let round = 0;
  // ACT: 分组串行拼接，每次最多 8 个输入，避免镜头数增加时同时打开全部媒体。
  while (merged.length > 1) {
    const next: Clip[] = [];
    for (let index = 0; index < merged.length; index += 8) {
      signal.throwIfAborted();
      const group = merged.slice(index, index + 8);
      if (group.length === 1) { next.push(group[0]!); continue; }
      await report(`拼接分集：第 ${round + 1} 轮 ${Math.floor(index / 8) + 1}/${Math.ceil(merged.length / 8)}`);
      const duration = group.reduce((sum, clip) => sum + clip.duration, 0);
      const path = await step(`merge${round + 1}Part${Math.floor(index / 8) + 1}`, path => {
        const command = ffmpeg();
        const graph: string[] = [];
        for (const [input, clip] of group.entries()) {
          command.input(clip.path);
          graph.push(`[${input}:v:0]trim=duration=${clip.duration},setpts=PTS-STARTPTS[v${input}];[${input}:a:0]atrim=duration=${clip.duration},asetpts=PTS-STARTPTS[a${input}]`);
        }
        graph.push(`${group.map((_, input) => `[v${input}][a${input}]`).join("")}concat=n=${group.length}:v=1:a=1[v][a]`);
        command.complexFilter(graph.join(";")).output(path).duration(duration).videoCodec("libx264").audioCodec("aac").audioBitrate(192).format("mp4")
          .outputOptions("-map", "[v]", "-map", "[a]", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p", "-threads", "2", "-movflags", "+faststart");
        return command;
      });
      next.push({ path, duration });
    }
    merged = next;
    round++;
  }
  let source = merged[0]!.path;
  if (assembly.musicPath) {
    await report("混合背景音乐…");
    const path = await step("mixed", path => {
      const command = ffmpeg(source).input(assembly.musicPath).seekInput(assembly.musicStart);
      command.complexFilter(`[1:a:0]atrim=duration=${total},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${assembly.musicVolume},apad,atrim=duration=${total}[m];[0:a:0][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=0[a]`)
        .output(path).duration(total).videoCodec("copy").audioCodec("aac").audioBitrate(192).format("mp4")
        .outputOptions("-map", "0:v:0", "-map", "[a]", "-threads", "2", "-movflags", "+faststart");
      return command;
    });
    source = path;
  }
  await report(assembly.burnSubtitles && subtitlesPath ? "写入画面字幕…" : "封装成片…");
  const burn = assembly.burnSubtitles && !!subtitlesPath;
  const videoPath = await step("final", videoPath => {
    const final = ffmpeg({ source, subtitles: burn ? { path: subtitlesPath, fontSize: assembly.fontSize } : undefined }).output(videoPath).duration(total)
      .videoCodec(burn ? "libx264" : "copy").audioCodec("copy").format("mp4").outputOptions("-map", "0:v:0", "-map", "0:a:0", "-threads", "2", "-movflags", "+faststart");
    if (burn) final.outputOptions("-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p");
    return final;
  });
  await report("核对导出文件…");
  let data: FfprobeData;
  try {
    data = await probeEpisodeMedia(ffmpeg, videoPath, signal);
  } catch (error) {
    signal.throwIfAborted();
    const reason = error instanceof Error ? `：${error.message}` : "";
    throw new Error(`导出文件无法读取或已失效${reason}`);
  }
  const video = streamDuration(data, "video", "导出文件");
  const audio = streamDuration(data, "audio", "导出文件");
  if (video.stream.width !== width || video.stream.height !== height || Math.abs(video.duration - total) > 0.1 || Math.abs(audio.duration - total) > 0.1) throw new Error("导出文件的画幅或时长不符合本次设置，请保留项目文件并核对处理记录");
  return options.publish(videoPath, subtitlesPath, video.duration);
}
