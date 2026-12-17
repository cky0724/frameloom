<template>
  <main class="autoEpisodePage" aria-label="自动生集工作台">
    <div class="projectToolbar">
      <label for="autoProject">保存项目</label>
      <el-select id="autoProject" :modelValue="directory" filterable :disabled="selecting || panel?.busy" placeholder="选择作品保存项目" aria-label="自动生集保存项目" @change="selectProject">
        <el-option v-for="item in projects" :key="item.directory" :value="item.directory" :label="item.name" />
      </el-select>
      <el-button :disabled="selecting || panel?.busy" :loading="picker?.selecting" @click="chooseProject">新建或选择项目</el-button>
    </div>
    <p v-if="selectionError" class="selectionError" role="alert">{{ selectionError }}</p>
    <autoEpisodePanel v-if="directory" :key="directory" ref="panel" :directory="directory" :importProduction="importProduction" :openProduction="openProduction" />
    <workspacePicker ref="picker" hideTrigger />
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import { useWorkspaceStore } from "@/stores/workspace";
import { currentUser, publicWeb } from "@/stores/multiTenant";
import http from "@/lib/http";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import autoEpisodePanel from "../workspace/panels/autoEpisode/index.vue";
import { emptyProduction, parseProduction, productionMaxBytes, productionPath, type ProductionData } from "../workspace/panels/production/productionData";
import { documentError } from "../workspace/panels/document/documentSession";
import workspacePicker from "./workspacePicker.vue";

const workspace = useWorkspaceStore();
const router = useRouter();
const directory = ref("");
const accountRoot = ref("");
const selecting = ref(true);
const selectionError = ref("");
const picker = ref<InstanceType<typeof workspacePicker>>();
const panel = ref<InstanceType<typeof autoEpisodePanel>>();
const lifetime = new AbortController();
const projects = computed(() => workspace.projectList.filter(item => !isAccountRoot(item.directory)));
let openingProduction = false;

function isAccountRoot(path: string) {
  return !!accountRoot.value && path.replaceAll("\\", "/").replace(/\/$/, "") === accountRoot.value.replaceAll("\\", "/").replace(/\/$/, "");
}

async function selectProject(path: string) {
  if (selecting.value || panel.value?.busy) return;
  selectionError.value = "";
  if (path === directory.value) return;
  selecting.value = true;
  try {
    await panel.value?.flushSave();
    if (isAccountRoot(path)) throw new Error("请选择具体的项目文件夹，账号总目录仅用于存放多个项目");
    const selected = await workspace.addProject(path, undefined, lifetime.signal);
    lifetime.signal.throwIfAborted();
    directory.value = selected.directory;
    workspace.autoEpisodeDirectory = selected.directory;
  } catch (error) {
    if (!lifetime.signal.aborted) selectionError.value = documentError(error);
  } finally { selecting.value = false; }
}

async function chooseProject() {
  const selected = await picker.value?.chooseDirectory();
  if (selected) await selectProject(selected);
}

async function importProduction(value: ProductionData) {
  const targetDirectory = directory.value;
  const incoming = parseProduction(JSON.parse(JSON.stringify(value)));
  if (incoming.episodes.length !== 1) throw new Error("自动生集每次只能转入一集");
  const files = useWorkspaceFiles(targetDirectory);
  const { entries } = await files.list("", lifetime.signal);
  const snapshot = entries.some(entry => entry.path === productionPath)
    ? await files.readTextSnapshot(productionPath, { maxBytes: productionMaxBytes, signal: lifetime.signal }) : undefined;
  lifetime.signal.throwIfAborted();
  const stored = snapshot ? parseProduction(JSON.parse(snapshot.text)) : emptyProduction();
  if (stored.episodes.some(episode => episode.id === incoming.episodes[0]!.id)) return;
  const merged = parseProduction({ ...stored, characters: [...stored.characters, ...incoming.characters], scenes: [...stored.scenes, ...incoming.scenes], episodes: [...stored.episodes, ...incoming.episodes] });
  const text = `${JSON.stringify(merged, null, 2)}\n`;
  if (new TextEncoder().encode(text).byteLength > productionMaxBytes) throw new Error("制作记录超过 8 MB，请拆分项目");
  // ACT: 独立入口按原内容修订号合并一集；冲突保留原制作记录，交接按钮可显式重试。
  if (snapshot) await files.writeTextSnapshot(productionPath, text, snapshot);
  else await files.write(productionPath, text, true, lifetime.signal);
}

async function openProduction(episodeId: string) {
  openingProduction = true;
  try {
    await workspace.openProject(directory.value, directory.value, lifetime.signal);
    if (await router.push({ path: "/workspace", query: { episodeId } })) throw new Error("制作台未能打开，请稍后重试");
  } finally { openingProduction = false; }
}

async function beforeNavigate() {
  if (openingProduction) return true;
  if (selecting.value || panel.value?.busy && !panel.value?.backgroundActive) {
    ElMessage.warning("自动分镜规划正在处理，请等待完成后再切换页面");
    return false;
  }
  try { if (!panel.value?.backgroundActive) await panel.value?.flushSave(); return true; }
  catch (error) { ElMessage.error(documentError(error)); return false; }
}
onBeforeRouteUpdate(beforeNavigate);
onBeforeRouteLeave(beforeNavigate);
onMounted(async () => {
  try {
    if (publicWeb.value && currentUser.value?.role === "user") {
      accountRoot.value = (await http<{ absolutePath: string }>({ method: "GET", url: "/api/workspaces/list", signal: lifetime.signal })).absolutePath;
    }
    const selected = [workspace.autoEpisodeDirectory, workspace.project?.directory, projects.value[0]?.directory].find(path => path && !isAccountRoot(path));
    selecting.value = false;
    if (selected) await selectProject(selected);
  } catch (error) {
    if (!lifetime.signal.aborted) selectionError.value = documentError(error);
  } finally { selecting.value = false; }
});
onScopeDispose(() => lifetime.abort());
</script>

<style scoped lang="scss">
.autoEpisodePage {
  display: flex;
  flex-direction: column;
  background: var(--el-bg-color);

  .projectToolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
    padding: 20px 28px;
    border-bottom: 1px solid var(--el-border-color-light);

    label { font-size: 14px; }
    .el-select { flex: 1; min-width: 160px; max-width: 360px; }
    .el-button { margin: 0; }
  }

  .selectionError { padding: 0 28px; color: var(--el-color-danger); overflow-wrap: anywhere; }
  .autoEpisodePanel { flex: 1; }

  @media (max-width: 650px) {
    .projectToolbar { padding: 16px; }
  }
}
</style>
