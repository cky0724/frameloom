import { defineStore } from "pinia";
import { ref } from "vue";
import axios from "axios";
import type { AgentAttachment } from "@/components/agent/types";
import { currentUser, publicWeb } from "@/stores/multiTenant";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { isCanvasFile } from "@/pages/workspace/canvasFile";

export type Project = {
  directory: string;
  name: string;
  lastOpenedAt: number;
};

export const useWorkspaceStore = defineStore("workspace", () => {
  const project = ref<Project | null>(null);
  const projectList = ref<Project[]>([]);
  const autoEpisodeDirectory = ref("");
  const videoRecreationDirectory = ref("");
  const projectLoading = ref(false);
  const projectLoadingDrawn = ref(false);
  const projectLoadingVisible = ref(false);
  const pendingAgentMessage = ref<{ directory: string; prompt: string; attachments?: AgentAttachment[]; model: string; reasoningEffort: string } | null>(null);

  async function resolveProjectDirectory(path: string, signal?: AbortSignal): Promise<string> {
    const { data } = await axios.get<{ code: number; data?: { directory: string }; message?: string }>("/api/workspaces/check", {
      params: { directory: path }, headers: { "x-toonflow-workspace": "1" }, signal,
    });
    signal?.throwIfAborted();
    if (data.code !== 200 || !data.data?.directory) throw new Error(data.message || "工作目录校验失败");
    const directory = data.data.directory;
    if (!publicWeb.value || currentUser.value?.role !== "user") return directory;
    const { data: root } = await axios.get<{ data: { absolutePath: string } }>("/api/workspaces/list", { signal });
    signal?.throwIfAborted();
    if (directory !== root.data.absolutePath) return directory;
    const files = useWorkspaceFiles(directory);
    const { entries } = await files.list("", signal);
    // ACT: 兼容直接保存在账号根目录的旧项目；仅恢复没有自身画布的单项目容器，不猜多个项目的归属。
    if (entries.some(entry => entry.type === "file" && entry.name === "production.json")) return directory;
    for (const entry of entries) {
      if (entry.type === "file" && /\.json$/i.test(entry.name) && await isCanvasFile(files, entry.path, signal)) return directory;
    }
    const folders = entries.filter(entry => entry.type === "directory" && !entry.name.startsWith(".")
      && !["assets", "exports", "autoepisodes"].includes(entry.name.toLowerCase()));
    if (folders.length !== 1) throw new Error("请选择具体的项目文件夹，账号总目录仅用于存放多个项目");
    return resolveProjectDirectory(`${directory.replaceAll("\\", "/").replace(/\/$/, "")}/${folders[0]!.path}`, signal);
  }

  async function addProject(path: string, name?: string, signal?: AbortSignal, previousDirectory = path) {
    const checkedDirectory = await resolveProjectDirectory(path, signal);
    const existing = projectList.value.find(project => project.directory === checkedDirectory)
      ?? projectList.value.find(project => project.directory === previousDirectory);
    const existingName = existing?.directory === checkedDirectory || previousDirectory !== path ? existing?.name : undefined;
    const added = { directory: checkedDirectory, name: name?.trim() || existingName || checkedDirectory.split(/[\\/]/).filter(Boolean).at(-1) || checkedDirectory, lastOpenedAt: Date.now() };
    projectList.value = [
      added,
      ...projectList.value.filter(item => item.directory !== previousDirectory && item.directory !== checkedDirectory),
    ];
    return added;
  }

  async function openProject(path: string, previousDirectory = path, signal?: AbortSignal) {
    project.value = await addProject(path, undefined, signal, previousDirectory);
    pendingAgentMessage.value = null;
  }

  function renameProject(path: string, name: string) {
    const target = projectList.value.find(item => item.directory === path);
    if (!target || !name.trim()) return;
    target.name = name.trim();
    if (project.value?.directory === path) project.value = target;
  }

  function removeProject(path: string) {
    projectList.value = projectList.value.filter(item => item.directory !== path);
    if (project.value?.directory === path) project.value = null;
    if (videoRecreationDirectory.value === path) videoRecreationDirectory.value = "";
  }

  return { project, projectList, autoEpisodeDirectory, videoRecreationDirectory, projectLoading, projectLoadingDrawn, projectLoadingVisible, pendingAgentMessage, resolveProjectDirectory, addProject, openProject, renameProject, removeProject };
}, {
  persist: {
    key: "toonflow.projectList",
    pick: ["project", "projectList", "autoEpisodeDirectory", "videoRecreationDirectory"],
  },
});
