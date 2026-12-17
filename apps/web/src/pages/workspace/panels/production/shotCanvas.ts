import type { CanvasContext } from "@toonflow/tool-canvas/runtime";
import { referenceKey, shotPrompt, type NodeReference, type ProductionData, type ProductionEpisode, type ProductionShot } from "./productionData";

export type ProductionCanvasAccess = (directory: string, path?: string, name?: string) => Promise<CanvasContext>;

export async function prepareShotCanvas(options: {
  data: ProductionData;
  episode: ProductionEpisode;
  shot: ProductionShot;
  directory: string;
  getCanvas: ProductionCanvasAccess;
  save: () => Promise<void>;
  signal: AbortSignal;
}) {
  const { data, episode, shot, directory, getCanvas, save, signal } = options;
  const prompt = shotPrompt(data, shot);
  if (!shot.prompt.trim()) throw new Error("请先填写分镜画面描述");
  const entities = [...data.characters.filter(entity => shot.characterIds.includes(entity.id)), ...data.scenes.filter(entity => entity.id === shot.sceneId)];
  const missingReferences = entities.filter(entity => !entity.reference);
  if (missingReferences.length) throw new Error("镜头“" + shot.name + "”缺少角色／场景参考节点：" + missingReferences.map(entity => entity.name).join("、") + "；请先关联参考图节点");
  const sources = [...new Map(entities.flatMap(entity => entity.reference ? [[referenceKey(entity.reference), entity] as const] : [])).values()];
  if (sources.length > 16) throw new Error("单镜头最多关联 16 张角色／场景参考图");
  // 先核实来源；没有图片的参考节点不能被当作可用参考传给生成节点。
  const images: { source: NodeReference; label: string; path: string; mimeType: string }[] = [];
  for (const entity of sources) {
    signal.throwIfAborted();
    const source = entity.reference!;
    let result: { nodes: { outputs?: { image?: { dataType?: string; value?: { url?: string; mimeType?: string } } }; truncated: unknown[] }[] };
    try {
      const context = await getCanvas(directory, source.canvasPath);
      result = await context.call({ name: "getCanvasNodes", args: { nodeIds: [source.nodeId], fields: ["outputs"], textLimit: 4000 } }, signal) as typeof result;
    } catch (cause) {
      if (signal.aborted) throw cause;
      throw new Error("镜头“" + shot.name + "”的参考节点不可用：" + entity.name);
    }
    const node = result.nodes[0];
    const output = node?.outputs?.image;
    if (node?.truncated.length || output?.dataType !== "IMAGE" || !output.value?.url || !output.value.mimeType) throw new Error("镜头“" + shot.name + "”的参考图尚无可用图片：" + entity.name);
    images.push({ source, label: entity.name, path: output.value.url, mimeType: output.value.mimeType });
  }
  signal.throwIfAborted();
  const context = await getCanvas(directory, episode.canvasPath || undefined, `episode${episode.id.replaceAll("-", "")}`);
  if (!episode.canvasPath) { episode.canvasPath = context.id; await save(); }
  if ([shot.image, shot.video].some(reference => reference && reference.canvasPath !== context.id)) throw new Error("镜头节点须在本集画布中，请先调整关联");
  const row = episode.shots.indexOf(shot) * 800;
  async function addNode(type: string, label: string, x: number, y = row) {
    signal.throwIfAborted();
    const result = await context.call({ name: "addNode", args: { type, label: label.slice(0, 200), position: { x, y } } }, signal) as { node: { id: string } };
    return result.node.id;
  }
  if (!shot.image) {
    shot.image = { canvasPath: context.id, nodeId: await addNode("remote-imageGenerationNode", `${shot.name} · 画面`, 0) };
    await save();
  }
  if (!shot.video) {
    shot.video = { canvasPath: context.id, nodeId: await addNode("remote-videoGenerationNode", `${shot.name} · 视频`, 600) };
    await save();
  }
  async function tool(nodeId: string, name: string, args: Record<string, unknown>) {
    signal.throwIfAborted();
    await context.call({ name: "nodeTools", args: { nodeId, name: `node:${name}`, args } }, signal);
  }
  await tool(shot.image.nodeId, "setPrompt", { prompt });
  await tool(shot.video.nodeId, "setPrompt", { prompt });
  const referenceNodes: typeof shot.references = [];
  for (const [index, image] of images.entries()) {
    let binding = shot.references.find(reference => referenceKey(reference.source) === referenceKey(image.source));
    if (!binding) {
      const nodeId = image.source.canvasPath === context.id ? image.source.nodeId : await addNode("remote-imageNode", image.label, -500, row + index * 260);
      binding = { source: { ...image.source }, nodeId };
      // 每创建一个节点立即登记；后续失败保留已完成内容，重试继续使用原节点。
      shot.references.push(binding);
      await save();
    }
    if (image.source.canvasPath !== context.id) await tool(binding.nodeId, "setImage", { path: image.path, mimeType: image.mimeType });
    referenceNodes.push(binding);
  }
  const activeSources = new Set(referenceNodes.map(binding => referenceKey(binding.source)));
  const oldNodes = new Set(shot.references.filter(binding => !activeSources.has(referenceKey(binding.source))).map(binding => binding.nodeId));
  if (oldNodes.size) {
    const result = await context.call({ name: "getCanvasEdges", args: { nodeIds: [shot.image.nodeId], direction: "incoming", limit: 200 } }, signal) as {
      edges: { id: string; source: string; target: string; sourceHandle?: string; targetHandle?: string }[]; hasMore: boolean;
    };
    if (result.hasMore) throw new Error("镜头输入连线超过单次同步范围，请先在画布整理连线");
    const edgeIds = result.edges.filter(edge => oldNodes.has(edge.source) && edge.sourceHandle === "image" && edge.targetHandle === "in").map(edge => edge.id);
    for (let index = 0; index < edgeIds.length; index += 64) await context.call({ name: "deleteEdges", args: { edgeIds: edgeIds.slice(index, index + 64) } }, signal);
  }
  await context.call({ name: "connectNodes", args: { connections: [
    ...referenceNodes.map(binding => ({ source: binding.nodeId, sourceHandle: "image", target: shot.image!.nodeId, targetHandle: "in" })),
    { source: shot.image.nodeId, sourceHandle: "image", target: shot.video.nodeId, targetHandle: "in" },
  ] } }, signal);
  shot.references = referenceNodes;
  await save();
  await getCanvas(directory, context.id);
  await context.call({ name: "fitCanvas", args: { nodeIds: [shot.image.nodeId, shot.video.nodeId] } }, signal);
}
