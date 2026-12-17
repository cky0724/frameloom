import type { EpisodeAssembly, ShotEdit } from "@toonflow/ffmpeg/episode";
export type NodeReference = { canvasPath: string; nodeId: string };
export type ProductionEntity = { id: string; name: string; description: string; reference: NodeReference | null };
export type { ProductionCaption, ShotEdit, EpisodeAssembly } from "@toonflow/ffmpeg/episode";
export { emptyShotEdit, emptyEpisodeAssembly } from "@toonflow/ffmpeg/episode";
export type ProductionShot = {
  id: string;
  name: string;
  prompt: string;
  dialogue: string;
  camera: string;
  characterIds: string[];
  sceneId: string;
  image: NodeReference | null;
  video: NodeReference | null;
  voice?: NodeReference | null;
  edit?: ShotEdit;
  references: { source: NodeReference; nodeId: string }[];
};
export type ProductionEpisode = { id: string; name: string; description: string; scriptPath: string; canvasPath: string; shots: ProductionShot[]; assembly?: EpisodeAssembly };
export type ProductionData = {
  toonflowProduction: true;
  version: 1;
  synopsis: string;
  scriptPath: string;
  characters: ProductionEntity[];
  scenes: ProductionEntity[];
  episodes: ProductionEpisode[];
};

export const productionPath = "production.json";
export const productionMaxBytes = 8 * 1024 * 1024;

export function emptyProduction(): ProductionData {
  return { toonflowProduction: true, version: 1, synopsis: "", scriptPath: "", characters: [], scenes: [], episodes: [] };
}

// ACT: 制作记录沿用项目文件与现有内容哈希 CAS；尚不引入组织协作或多实例数据库模型。
export function parseProduction(value: unknown): ProductionData {
  function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("制作记录格式无效");
    return value as Record<string, unknown>;
  }
  function text(value: unknown, max: number, required = false): asserts value is string {
    if (typeof value !== "string" || value.length > max || value.includes("\0") || required && !value.trim()) throw new Error("制作记录字段为空或超出长度限制");
  }
  function path(value: unknown) {
    text(value, 4096);
    if (value && (value.includes("\\") || value.includes(":") || value.startsWith("/") || value.split("/").some(part => !part || part === "." || part === ".."))) throw new Error("制作记录只能引用项目内的相对路径");
  }
  function list(value: unknown, max?: number): unknown[] {
    if (!Array.isArray(value) || max !== undefined && value.length > max) throw new Error("制作记录数量超出限制");
    return value;
  }
  function id(value: unknown): asserts value is string {
    text(value, 128, true);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(value)) throw new Error("制作记录标识无效");
  }
  function number(value: unknown, min: number, max?: number) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || max !== undefined && value > max) throw new Error("成片时间或音量超出允许范围");
  }
  function reference(value: unknown) {
    if (value === null) return;
    const entry = object(value);
    path(entry.canvasPath);
    text(entry.canvasPath, 4096, true);
    text(entry.nodeId, 256, true);
    if (/[\\/]/.test(entry.nodeId) || [".", ".."].includes(entry.nodeId)) throw new Error("画布节点引用无效");
  }
  const allIds = new Set<string>();
  function named(value: unknown) {
    const entry = object(value);
    id(entry.id);
    if (allIds.has(entry.id)) throw new Error("制作记录标识重复");
    allIds.add(entry.id);
    text(entry.name, 120, true);
    return entry;
  }
  function entities(value: unknown) {
    return list(value, 2000).map(value => {
      const entry = named(value);
      text(entry.description, 10000);
      reference(entry.reference);
      return entry.id as string;
    });
  }
  const data = object(value);
  if (data.toonflowProduction !== true || data.version !== 1) throw new Error("不支持此制作记录格式或版本，原文件未修改");
  text(data.synopsis, 20000);
  path(data.scriptPath);
  const characterIds = new Set(entities(data.characters));
  const sceneIds = new Set(entities(data.scenes));
  for (const value of list(data.episodes, 200)) {
    const episode = named(value);
    text(episode.description, 10000);
    path(episode.scriptPath);
    path(episode.canvasPath);
    if (episode.assembly !== undefined) {
      const assembly = object(episode.assembly);
      if (!["portrait", "landscape", "square"].includes(assembly.size as string) || typeof assembly.burnSubtitles !== "boolean") throw new Error("成片设置无效");
      path(assembly.musicPath);
      number(assembly.musicStart, 0, 86400);
      number(assembly.musicVolume, 0, 2);
      number(assembly.fontSize, 12, 36);
      if (!Number.isInteger(assembly.fontSize)) throw new Error("字幕字号须为整数");
      if (assembly.latest !== undefined) {
        const latest = object(assembly.latest);
        path(latest.videoPath);
        path(latest.subtitlesPath);
        text(latest.createdAt, 64, true);
        if (!Number.isFinite(Date.parse(latest.createdAt as string))) throw new Error("成片导出日期无效");
        number(latest.duration, 0.001);
        if (typeof latest.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(latest.sourceHash)) throw new Error("成片快照标识无效");
      }
    }
    for (const value of list(episode.shots)) {
      const shot = named(value);
      text(shot.prompt, 20000);
      text(shot.dialogue, 10000);
      text(shot.camera, 2000);
      text(shot.sceneId, 128);
      if (shot.sceneId && !sceneIds.has(shot.sceneId)) throw new Error("分镜引用了不存在的场景");
      const characters = list(shot.characterIds, 2000);
      if (new Set(characters).size !== characters.length || characters.some(id => typeof id !== "string" || !characterIds.has(id))) throw new Error("分镜引用的角色无效");
      reference(shot.image);
      reference(shot.video);
      if (shot.voice !== undefined) reference(shot.voice);
      if (shot.edit !== undefined) {
        const edit = object(shot.edit);
        path(edit.videoPath);
        path(edit.voicePath);
        for (const field of ["videoStart", "voiceStart", "voiceDuration", "voiceOffset"]) number(edit[field], 0, 86400);
        number(edit.duration, 0.1, 600);
        number(edit.originalVolume, 0, 2);
        number(edit.voiceVolume, 0, 2);
        const captionIds = new Set<string>();
        for (const value of list(edit.captions, 1000)) {
          const caption = object(value);
          id(caption.id);
          if (captionIds.has(caption.id)) throw new Error("字幕标识重复");
          captionIds.add(caption.id);
          number(caption.start, 0, 600);
          number(caption.end, 0, 600);
          text(caption.text, 2000);
        }
      }
      const referenceIds = new Set<string>();
      for (const value of list(shot.references, 2000)) {
        const entry = object(value);
        reference(entry.source);
        if (entry.source === null) throw new Error("参考图来源不能为空");
        text(entry.nodeId, 256, true);
        if (/[\\/]/.test(entry.nodeId)) throw new Error("参考图节点标识无效");
        const key = JSON.stringify(entry.source);
        if (referenceIds.has(key)) throw new Error("参考图来源重复");
        referenceIds.add(key);
      }
    }
  }
  return value as ProductionData;
}

export function shotPrompt(data: ProductionData, shot: ProductionShot) {
  const characters = data.characters.filter(character => shot.characterIds.includes(character.id));
  const scene = data.scenes.find(scene => scene.id === shot.sceneId);
  return [
    shot.prompt,
    ...characters.map(character => `角色：${character.name}\n${character.description}`),
    scene ? `场景：${scene.name}\n${scene.description}` : "",
    shot.camera ? `镜头：${shot.camera}` : "",
    shot.dialogue ? `对白：${shot.dialogue}` : "",
  ].filter(Boolean).join("\n\n");
}

export function referenceKey(reference: NodeReference | null) {
  return reference ? JSON.stringify([reference.canvasPath, reference.nodeId]) : "";
}
