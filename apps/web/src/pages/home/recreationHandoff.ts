import useWorkspaceFiles from "@/lib/workspaceFiles";
import { emptyProduction, parseProduction, productionMaxBytes, productionPath } from "@/pages/workspace/panels/production/productionData";
import { videoRecreationCanvas, videoRecreationProduction, type VideoRecreationTask } from "./videoRecreationData";

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sourceTime(value: number) {
  return `${Math.floor(value / 60).toString().padStart(2, "0")}:${(value % 60).toFixed(2).padStart(5, "0")}`;
}

async function writeOwnedFile(files: ReturnType<typeof useWorkspaceFiles>, path: string, text: string) {
  try { await files.write(path, text, true); }
  catch (error) {
    const value = error as { response?: { data?: { data?: { code?: string } } } };
    if (value.response?.data?.data?.code !== "EEXIST") throw error;
    if (await files.readText(path) !== text) throw new Error("制作素材已存在且内容不同，未覆盖：" + path);
  }
}

function isAlreadyPresent(error: unknown) {
  const value = error as { code?: string; response?: { data?: { data?: { code?: string } } } };
  return value.response?.data?.data?.code === "EEXIST" || value.code === "EEXIST";
}

export async function handoffRecreation(directory: string, task: VideoRecreationTask) {
  const files = useWorkspaceFiles(directory);
  const incoming = videoRecreationProduction(task);
  const canvas = videoRecreationCanvas(task);
  const runPath = "videoRecreation/run" + task.id.replaceAll("-", "");
  const scriptPath = incoming.episodes[0]!.scriptPath;
  const canvasPath = incoming.episodes[0]!.canvasPath;
  const script = ["# " + task.name, "", task.theme, "", ...task.scenes.map(scene =>
    "## 镜头 " + scene.index + " · 源片 " + sourceTime(scene.sourceStart) + "–" + sourceTime(scene.sourceEnd) + " · 目标 " + scene.targetDuration + " 秒\n\n"
      + (scene.dialogue ? task.language + "对白" : "无对白") + "\n\n" + (scene.dialogue || scene.description)
      + "\n\n画面：" + scene.description + "\n\n提示词：" + scene.prompt)].join("\n");
  const canvasText = JSON.stringify(canvas, null, 2) + "\n";
  const scriptText = script + "\n";
  const entries = (await files.list()).entries;
  const snapshot = entries.some(entry => entry.name === productionPath)
    ? await files.readTextSnapshot(productionPath, { maxBytes: productionMaxBytes }) : undefined;
  const stored = snapshot ? parseProduction(JSON.parse(snapshot.text)) : emptyProduction();
  const episodeId = incoming.episodes[0]!.id;
  const existing = stored.episodes.find(episode => episode.id === episodeId);
  if (existing) {
    if (stableJson(existing) !== stableJson(incoming.episodes[0])) throw new Error("制作台已存在同编号但内容不同的分集，未覆盖现有内容");
    return;
  }
  await files.mkdir("videoRecreation").catch(error => { if (!isAlreadyPresent(error)) throw error; });
  await files.mkdir(runPath).catch(error => { if (!isAlreadyPresent(error)) throw error; });
  await writeOwnedFile(files, canvasPath, canvasText);
  await writeOwnedFile(files, scriptPath, scriptText);

  const merged = parseProduction({ ...stored, synopsis: stored.synopsis || incoming.synopsis, scriptPath: stored.scriptPath || incoming.scriptPath,
    characters: [...stored.characters, ...incoming.characters], scenes: [...stored.scenes, ...incoming.scenes], episodes: [...stored.episodes, ...incoming.episodes] });
  const text = JSON.stringify(merged, null, 2) + "\n";
  if (new TextEncoder().encode(text).byteLength > productionMaxBytes) throw new Error("制作记录超过 8 MiB，未覆盖现有内容");
  if (snapshot) await files.writeTextSnapshot(productionPath, text, snapshot);
  else await files.write(productionPath, text, true);
}
