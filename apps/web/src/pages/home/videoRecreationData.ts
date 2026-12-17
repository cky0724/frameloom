import { z } from "@toonflow/nodes-scaffold/nodeTools";
import { emptyEpisodeAssembly, emptyShotEdit, emptyProduction, parseProduction, type ProductionData } from "../workspace/panels/production/productionData";

const relativePath = z.string().min(1).max(4096).refine(value => !/[\\:\x00-\x1f]/.test(value) && !value.startsWith("/") && value.split("/").every(part => part && part !== "." && part !== ".."));
const modelIdentity = z.strictObject({ providerId: z.string().min(1).max(96), modelId: z.string().min(1).max(256) });
const referenceMode = z.custom<`${"image" | "video" | "audio"}Reference:${number}`>(value => typeof value === "string"
  && /^(image|video|audio)Reference:(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-6])$/.test(value));
const fileReferenceSchema = z.strictObject({ path: relativePath, mimeType: z.string().min(1).max(128), size: z.number().int().positive().max(100 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const outputSchema = fileReferenceSchema;
const attemptSchema = z.strictObject({ taskId: z.uuid(), state: z.enum(["submitting", "running", "cancelling", "interrupted", "succeeded", "failed", "cancelled", "superseded"]), requestHash: z.string().regex(/^[a-f0-9]{64}$/), error: z.string().max(4000), output: outputSchema.optional() });
const visionSchema = z.strictObject({ model: modelIdentity, frameSha256: z.string().regex(/^[a-f0-9]{64}$/), analyzedAt: z.number().finite().nonnegative() });
const visionAttemptSchema = z.strictObject({ taskId: z.uuid(), state: z.enum(["submitting", "running", "interrupted", "succeeded", "failed"]), model: modelIdentity, frameSha256: z.string().regex(/^[a-f0-9]{64}$/), requestHash: z.string().regex(/^[a-f0-9]{64}$/), startedAt: z.number().finite().nonnegative(), error: z.string().max(4000), suggestion: z.string().max(6000).optional() });
const sceneSchema = z.strictObject({
  id: z.uuid(), index: z.number().int().min(1), sourceStart: z.number().finite().min(0).max(180), sourceEnd: z.number().finite().min(0).max(180),
  targetDuration: z.number().finite().min(5).max(600), keyframePath: relativePath, keyframeSize: z.number().int().positive().max(20 * 1024 * 1024), keyframeSha256: z.string().regex(/^[a-f0-9]{64}$/), vision: visionSchema.optional(), visionAttempt: visionAttemptSchema.optional(), description: z.string().max(6000), dialogue: z.string().max(2000), camera: z.string().max(1000), prompt: z.string().max(10000), attempts: z.array(attemptSchema).max(20),
});
export const videoRecreationSchema = z.strictObject({
  toonflowVideoRecreation: z.literal(true), version: z.literal(1), id: z.uuid(), name: z.string().trim().min(1).max(120),
  source: z.strictObject({ path: relativePath, sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().positive().max(100 * 1024 * 1024), duration: z.number().finite().positive().max(180).optional(), width: z.number().int().positive().optional(), height: z.number().int().positive().optional(), hasAudio: z.boolean().optional(), frameRate: z.number().positive().max(1000).optional(), streamIndex: z.number().int().nonnegative().optional(), offset: z.number().finite().nonnegative().optional() }),
  language: z.string().max(120).default("中文"), reference: fileReferenceSchema.extend({ mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]) }).optional(),
  theme: z.string().max(4000), style: z.string().max(2000), ratio: z.enum(["9:16", "16:9", "1:1"]), model: modelIdentity.optional(), resolution: z.string().max(64), mode: z.union([z.enum(["text", "singleImage", "endFrameOptional", "startFrameOptional"]), z.array(referenceMode).min(1).max(3)]).optional(), generateAudio: z.boolean(), scenes: z.array(sceneSchema),
  state: z.enum(["ready", "analyzing", "analyzed", "generating", "interrupted", "failed", "cancelled", "handoff", "complete"]), analysisError: z.string().max(4000).optional(), analysisRevision: z.number().int().nonnegative(), handedOff: z.boolean(), createdAt: z.number().finite().nonnegative(), updatedAt: z.number().finite().nonnegative(),
}).superRefine((task, context) => {
  const ids = new Set<string>();
  const taskIds = new Set<string>();

  for (const [index, scene] of task.scenes.entries()) {
    if (ids.has(scene.id) || scene.index !== index + 1 || scene.sourceEnd <= scene.sourceStart || scene.sourceEnd > (task.source.duration ?? 180)) {
      context.addIssue({ code: "custom", message: "镜头顺序、边界或标识无效", path: ["scenes", index] });
    }
    ids.add(scene.id);
    for (const attempt of scene.attempts) {
      if (taskIds.has(attempt.taskId)) context.addIssue({ code: "custom", message: "媒体任务编号重复", path: ["scenes", index, "attempts"] });
      taskIds.add(attempt.taskId);
    }
  }
  const timeline = [...task.scenes].sort((left, right) => left.sourceStart - right.sourceStart);
  if (timeline.length && (!task.source.duration || timeline[0]!.sourceStart !== 0 || timeline.at(-1)!.sourceEnd !== task.source.duration || timeline.some((scene, i) => i > 0 && timeline[i - 1]!.sourceEnd !== scene.sourceStart))) context.addIssue({ code: "custom", message: "分镜必须覆盖完整源时间线，且无重叠或缺口" });
});
export type VideoRecreationTask = z.infer<typeof videoRecreationSchema>;
export type VideoRecreationScene = VideoRecreationTask["scenes"][number];
export function emptyVideoRecreationTask(id: string, name: string, source: VideoRecreationTask["source"]): VideoRecreationTask {
  return { toonflowVideoRecreation: true, version: 1, id, name, source, language: "中文", theme: "", style: "", ratio: "9:16", resolution: "", generateAudio: false, scenes: [], state: "ready", analysisRevision: 0, handedOff: false, createdAt: Date.now(), updatedAt: Date.now() };
}

export function recreationOutput(scene: VideoRecreationScene) {
  return scene.attempts.findLast(item => item.state === "succeeded" && item.output)?.output;
}
export function recreationPrompt(task: VideoRecreationTask, scene: VideoRecreationScene) {
  return [task.theme, task.style, scene.description, scene.camera, scene.prompt, scene.dialogue && `对白（${task.language}）：${scene.dialogue}`].filter(Boolean).join("\n");
}
export function videoRecreationProduction(task: VideoRecreationTask): ProductionData {
  if (!task.scenes.length || task.scenes.some(scene => !recreationOutput(scene))) throw new Error("请先完成所有镜头的视频生成，再转入制作台");
  const canvasPath = `videoRecreation/run${task.id.replaceAll("-", "")}/canvas.json`;
  const scriptPath = `videoRecreation/run${task.id.replaceAll("-", "")}/script.md`;
  const data = emptyProduction();
  data.synopsis = task.theme;
  data.scriptPath = scriptPath;
  const characterId = `${task.id}-character`;
  if (task.reference) data.characters.push({ id: characterId, name: "角色／产品参考", description: "用户提供的参考图片；仅作为本项目画面参考。", reference: { canvasPath, nodeId: `${task.id}CharacterReference` } });
  data.scenes = task.scenes.map(scene => ({
    id: `${scene.id}-scene`, name: `镜头 ${scene.index}`,
    description: [task.theme, task.style, scene.description].filter(Boolean).join("\n"),
    reference: { canvasPath, nodeId: `${scene.id}Keyframe` },
  }));
  const episodeId = task.id;
  data.episodes = [{
    id: episodeId, name: task.name, description: task.theme, scriptPath, canvasPath,
    assembly: { ...emptyEpisodeAssembly(), size: ({ "9:16": "portrait", "16:9": "landscape", "1:1": "square" } as const)[task.ratio] },
    shots: task.scenes.map(scene => {
      const imageNodeId = `${scene.id}Keyframe`;
      const videoNodeId = `${scene.id}Video`;
      const output = recreationOutput(scene)!;
      return {
        id: scene.id, name: `镜头 ${scene.index}`, prompt: scene.prompt, dialogue: scene.dialogue, camera: scene.camera,
        characterIds: task.reference ? [characterId] : [], sceneId: `${scene.id}-scene`,
        image: { canvasPath, nodeId: imageNodeId }, video: { canvasPath, nodeId: videoNodeId }, references: [],
        edit: { ...emptyShotEdit(), videoPath: output.path, captions: scene.dialogue ? [{ id: scene.id, start: 0, end: scene.targetDuration, text: scene.dialogue }] : [], duration: scene.targetDuration, originalVolume: task.generateAudio ? 1 : 0 },
      };
    }),
  }];
  return parseProduction(data);
}

export function videoRecreationCanvas(task: VideoRecreationTask) {
  const referenceNodes = task.scenes.map(scene => ({
    id: `${scene.id}Keyframe`, type: "remote-imageNode", position: { x: -520, y: (scene.index - 1) * 420 },
    data: { label: `镜头 ${scene.index} · 源关键帧`, handles: [{ id: "image", type: "source", dataType: "IMAGE", label: "源关键帧" }],
      outputs: { image: { dataType: "IMAGE", value: { url: scene.keyframePath, mimeType: "image/jpeg" } } } },
  }));
  if (task.reference) referenceNodes.push({
    id: `${task.id}CharacterReference`, type: "remote-imageNode", position: { x: -980, y: 0 },
    data: { label: "角色／产品参考", handles: [{ id: "image", type: "source", dataType: "IMAGE", label: "参考图" }],
      outputs: { image: { dataType: "IMAGE", value: { url: task.reference.path, mimeType: task.reference.mimeType } } } },
  });
  const nodes = [...referenceNodes, ...task.scenes.map(scene => {
    const videoNodeId = `${scene.id}Video`;
    const output = recreationOutput(scene);
    return { id: videoNodeId, type: "remote-videoGenerationNode", position: { x: 0, y: (scene.index - 1) * 420 }, data: {
        label: `镜头 ${scene.index} · 视频`, prompt: recreationPrompt(task, scene), promptModel: [],
        model: task.model ? JSON.stringify([task.model.providerId, task.model.modelId]) : "", ratio: task.ratio,
        duration: scene.targetDuration, resolution: task.resolution, mode: JSON.stringify(task.mode ?? "singleImage"),
        generateAudio: task.generateAudio, other: {},
        handles: [{ id: "in", type: "target", dataType: ["IMAGE", "VIDEO", "AUDIO", "STRING"], label: "参考素材" }, { id: "video", type: "source", dataType: "VIDEO", label: "输出" }],
        outputs: output ? { video: { dataType: "VIDEO", value: { url: output.path, mimeType: output.mimeType } } } : {},
      } };
  })];
  const imageReferences = Array.isArray(task.mode) ? Number(task.mode.find(item => item.startsWith("imageReference:"))?.split(":")[1] ?? 0)
    : task.mode === "text" ? 0 : task.mode === "singleImage" ? 1 : 2;
  const roleImageOnly = !!task.reference && imageReferences === 1;
  const useKeyframe = imageReferences > 0 && !roleImageOnly;
  const useRoleImage = !!task.reference && imageReferences > 0;
  const edges = task.scenes.flatMap(scene => [
    ...(useKeyframe ? [{ source: `${scene.id}Keyframe`, target: `${scene.id}Video` }] : []),
    ...(useRoleImage ? [{ source: `${task.id}CharacterReference`, target: `${scene.id}Video` }] : []),
  ].map(edge => ({ ...edge, id: `${edge.source}:${edge.target}`, sourceHandle: "image", targetHandle: "in", type: "default" })));
  return { toonflowCanvas: true, videoRecreationId: task.id, nodes, edges, viewport: { x: 0, y: 0, zoom: 0.75 } };
}
