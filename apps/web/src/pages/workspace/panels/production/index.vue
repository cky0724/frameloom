<template>
  <section class="productionPanel" aria-label="漫剧制作工作台">
    <header class="productionHeader">
      <div>
        <span class="projectName">{{ workspace.project?.name }}</span>
        <h1>漫剧制作</h1>
        <p>从剧本到分镜，在画布中完成每个镜头。</p>
      </div>
      <div class="headerActions">
        <span class="saveState" role="status" aria-live="polite">{{ loading ? '读取中…' : !ready ? '未载入' : saving ? '保存中…' : dirty ? '有未保存修改' : '已保存' }}</span>
        <el-button :disabled="loading || busy || assembling || !ready" @click="run(flushSave)">保存</el-button>
        <el-button :disabled="loading || busy || assembling" @click="reload">重新读取</el-button>
      </div>
    </header>
    <div v-if="saveError" class="errorBanner" role="alert">
      <span>{{ saveError }}</span>
      <el-button v-if="data" size="small" @click="run(downloadDraft)">下载本地草稿</el-button>
    </div>
    <p v-if="loading" class="loadingState" role="status">正在读取制作记录…</p>
    <fieldset v-else-if="data" class="productionBody" :disabled="!ready || busy || assembling">
      <div class="storySummary">
        <el-input v-model="data.synopsis" type="textarea" :autosize="{ minRows: 2, maxRows: 5 }" :maxlength="20000" placeholder="项目梗概" aria-label="项目梗概" />
        <el-button :icon="IconFileText" @click="openScript()">项目剧本</el-button>
      </div>
      <nav class="productionTabs" aria-label="制作资料分类">
        <button v-for="tab in tabs" :key="tab.value" type="button" :class="{ selected: section === tab.value }" :aria-pressed="section === tab.value" @click="section = tab.value">
          <component :is="tab.icon" :size="18" aria-hidden="true" />{{ tab.label }}
          <span>{{ tab.value === 'episodes' ? data.episodes.length : data[tab.value].length }}</span>
        </button>
      </nav>
      <div v-if="section === 'episodes'" class="episodeLayout">
        <aside class="episodeSidebar" aria-label="集数列表">
          <div class="listHeader"><strong>集数</strong><el-button text :icon="IconPlus" :disabled="data.episodes.length >= 200" @click="addEpisode">新增集</el-button></div>
          <p v-if="!data.episodes.length" class="emptyHint">新建一集，开始编写剧本与分镜。</p>
          <article v-for="(item, index) in data.episodes" :key="item.id" class="episodeItem" :class="{ selected: selectedEpisodeId === item.id }">
            <button class="episodeSelect" type="button" :aria-pressed="selectedEpisodeId === item.id" @click="selectedEpisodeId = item.id">
              <span class="episodeNumber">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="episodeLabel"><strong>{{ item.name }}</strong><small>{{ item.shots.length }} 个分镜</small></span>
            </button>
            <div class="itemActions">
              <el-button text size="small" :icon="IconArrowUp" :disabled="index === 0" aria-label="集数上移" @click="moveItem(data.episodes, index, -1)" />
              <el-button text size="small" :icon="IconArrowDown" :disabled="index === data.episodes.length - 1" aria-label="集数下移" @click="moveItem(data.episodes, index, 1)" />
              <el-button text size="small" :icon="IconTrash" aria-label="移除集数记录" @click="removeEpisode(item)" />
            </div>
          </article>
        </aside>
        <div v-if="episode" class="episodeEditor">
          <div class="sectionHeading">
            <h2>{{ episode.name }}</h2>
            <div class="inlineActions">
              <el-button :icon="IconFileText" @click="openScript(episode)">本集剧本</el-button>
              <el-button :icon="IconVector" @click="openEpisodeCanvas(episode)">本集画布</el-button>
              <el-button :icon="IconMovie" @click="assemblyPanel?.scrollTo()">配音与成片</el-button>
            </div>
          </div>
          <p v-if="episode.canvasPath" class="fieldHint">本集画布：{{ episode.canvasPath }}</p>
          <el-form labelPosition="top" class="episodeForm" :disabled="!ready || busy || assembling">
            <el-form-item label="集数名称"><el-input v-model="episode.name" :maxlength="120" /></el-form-item>
            <el-form-item label="本集梗概"><el-input v-model="episode.description" type="textarea" :autosize="{ minRows: 2, maxRows: 5 }" :maxlength="10000" /></el-form-item>
          </el-form>
          <div class="sectionHeading shotHeading"><h3>分镜表</h3><el-button type="primary" :icon="IconPlus" @click="addShot">新增分镜</el-button></div>
          <p v-if="!episode.shots.length" class="emptyHint">添加分镜，填写画面、出场角色、场景与镜头描述。</p>
          <el-collapse v-model="expandedShots" class="shotList">
            <el-collapse-item v-for="(shot, index) in episode.shots" :key="shot.id" :name="shot.id">
              <template #title><span class="shotNumber">{{ String(index + 1).padStart(2, '0') }}</span><strong class="shotName">{{ shot.name }}</strong><span class="shotStatus">{{ shot.image && shot.video ? '已关联画布' : '待制作' }}</span></template>
              <el-form labelPosition="top" class="shotForm" :disabled="!ready || busy || assembling">
                <div class="shotToolbar">
                  <el-input v-model="shot.name" :maxlength="120" aria-label="分镜名称" />
                  <el-button text :icon="IconArrowUp" :disabled="index === 0" aria-label="分镜上移" @click="moveItem(episode.shots, index, -1)" />
                  <el-button text :icon="IconArrowDown" :disabled="index === episode.shots.length - 1" aria-label="分镜下移" @click="moveItem(episode.shots, index, 1)" />
                  <el-button text :icon="IconTrash" aria-label="移除分镜记录" @click="removeShot(shot)" />
                </div>
                <el-form-item label="画面描述"><el-input v-model="shot.prompt" type="textarea" :autosize="{ minRows: 3, maxRows: 10 }" :maxlength="20000" /></el-form-item>
                <div class="fieldRow">
                  <el-form-item label="出场角色"><el-select v-model="shot.characterIds" multiple filterable collapseTags :maxCollapseTags="3"><el-option v-for="entity in data.characters" :key="entity.id" :value="entity.id" :label="entity.name" /></el-select></el-form-item>
                  <el-form-item label="所属场景"><el-select v-model="shot.sceneId" clearable filterable><el-option v-for="entity in data.scenes" :key="entity.id" :value="entity.id" :label="entity.name" /></el-select></el-form-item>
                </div>
                <el-form-item label="景别与运镜"><el-input v-model="shot.camera" :maxlength="2000" /></el-form-item>
                <el-form-item label="对白"><el-input v-model="shot.dialogue" type="textarea" :autosize="{ minRows: 2, maxRows: 6 }" :maxlength="10000" /></el-form-item>
                <div class="fieldRow">
                  <el-form-item label="图片生成节点">
                    <el-select :modelValue="referenceKey(shot.image)" clearable filterable @update:modelValue="value => bindShotNode(shot, 'image', value)">
                      <el-option v-if="shot.image && missingReference(shot.image)" :value="referenceKey(shot.image)" label="原节点暂不可用，请刷新参考列表" disabled />
                      <el-option v-for="node in imageGenerationNodes" :key="nodeKey(node)" :value="nodeKey(node)" :label="nodeLabel(node)" />
                    </el-select>
                  </el-form-item>
                  <el-form-item label="视频生成节点">
                    <el-select :modelValue="referenceKey(shot.video)" clearable filterable @update:modelValue="value => bindShotNode(shot, 'video', value)">
                      <el-option v-if="shot.video && missingReference(shot.video)" :value="referenceKey(shot.video)" label="原节点暂不可用，请刷新参考列表" disabled />
                      <el-option v-for="node in videoGenerationNodes" :key="nodeKey(node)" :value="nodeKey(node)" :label="nodeLabel(node)" />
                    </el-select>
                  </el-form-item>
                </div>
                <div class="shotActions">
                  <el-button type="primary" :icon="IconVector" @click="prepareShot(shot)">{{ shot.image || shot.video ? '同步分镜到画布' : '创建镜头节点' }}</el-button>
                  <el-button v-if="shot.image" @click="openReference(shot.image)">打开图片节点</el-button>
                  <el-button v-if="shot.video" @click="openReference(shot.video)">打开视频节点</el-button>
                  <el-button text @click="run(() => copyPrompt(shot))">复制提示词</el-button>
                </div>
                <p class="fieldHint">角色／场景设定会加入提示词，参考图连接到图片节点。模型、画幅与时长在画布中选择，点击生成才会计费。</p>
              </el-form>
            </el-collapse-item>
          </el-collapse>
        </div>
      </div>
      <div v-else class="entitySection">
        <div class="sectionHeading"><h2>{{ section === 'characters' ? '角色设定' : '场景设定' }}</h2><el-button type="primary" :icon="IconPlus" :disabled="data[section].length >= 2000" @click="addEntity">{{ section === 'characters' ? '新增角色' : '新增场景' }}</el-button></div>
        <p class="fieldHint">共用同一份设定与参考图，供各集分镜关联使用。</p>
        <p v-if="!data[section].length" class="emptyHint">{{ section === 'characters' ? '添加角色后，可在分镜中选择出场角色。' : '添加场景后，可在分镜中选择所属场景。' }}</p>
        <div class="entityGrid">
          <article v-for="entity in data[section]" :key="entity.id" class="entityCard">
            <el-form labelPosition="top" :disabled="!ready || busy || assembling">
              <div class="entityTitle"><el-input v-model="entity.name" :maxlength="120" :aria-label="section === 'characters' ? '角色名称' : '场景名称'" /><el-button text :icon="IconTrash" aria-label="移除设定记录" @click="removeEntity(entity)" /></div>
              <el-form-item :label="section === 'characters' ? '外形、服装与性格' : '环境、风格与光线'"><el-input v-model="entity.description" type="textarea" :autosize="{ minRows: 4, maxRows: 10 }" :maxlength="10000" /></el-form-item>
              <el-form-item label="参考图片节点">
                <el-select :modelValue="referenceKey(entity.reference)" clearable filterable @update:modelValue="value => entity.reference = findReference(value)">
                  <el-option v-if="entity.reference && missingReference(entity.reference)" :value="referenceKey(entity.reference)" label="原节点暂不可用，请刷新参考列表" disabled />
                  <el-option v-for="node in imageNodes" :key="nodeKey(node)" :value="nodeKey(node)" :label="nodeLabel(node)" />
                </el-select>
              </el-form-item>
              <el-button v-if="entity.reference" text :icon="IconVector" @click="openReference(entity.reference)">查看参考图节点</el-button>
            </el-form>
          </article>
        </div>
      </div>
      <footer class="productionFooter"><span>{{ nodes.length }} 个可关联节点</span><el-button text :loading="nodesLoading" @click="run(refreshNodes)">刷新参考列表</el-button><span v-if="nodesError" class="referenceError" role="alert">{{ nodesError }}</span></footer>
    </fieldset>
    <episodeAssembly
      v-if="ready && section === 'episodes' && episode"
      ref="assemblyPanel"
      :episode="episode"
      :directory="directory"
      :nodes="nodes"
      :disabled="loading || busy || conflict || !ready"
      :save="flushSave"
      :flushCanvases="flushCanvases"
      :getCanvas="getCanvas"
      @busy="assembling = $event" />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";
import { useRoute } from "vue-router";
import axios from "axios";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconArrowDown, IconArrowUp, IconFileText, IconMovie, IconPhoto, IconPlus, IconTrash, IconUsers, IconVector } from "@tabler/icons-vue";
import { t } from "@toonflow/i18n/vue";
import { useWorkspaceStore } from "@/stores/workspace";
import useWorkspaceFiles, { type TextSnapshot } from "@/lib/workspaceFiles";
import saveFile from "@/lib/saveFile";
import { writeClipboardText } from "@/lib/clipboard";
import { documentError } from "../document/documentSession";
import type { DocumentNode, DocumentNodeOptions } from "../canvas/canvasFiles";
import { emptyProduction, parseProduction, productionMaxBytes, productionPath, referenceKey, shotPrompt, type NodeReference, type ProductionData, type ProductionEntity, type ProductionEpisode, type ProductionShot } from "./productionData";
import { prepareShotCanvas, type ProductionCanvasAccess } from "./shotCanvas";
import episodeAssembly from "./episodeAssembly.vue";

const props = defineProps<{
  active: boolean;
  readNodes: (directory: string, options?: DocumentNodeOptions) => Promise<DocumentNode[]>;
  openDocument: (directory: string, path: string) => Promise<void>;
  focusNode: (directory: string, canvasPath: string, nodeId: string) => Promise<void>;
  flushCanvases: (directory: string) => Promise<void>;
  getCanvas: ProductionCanvasAccess;
}>();
const workspace = useWorkspaceStore();
const route = useRoute();
const directory = workspace.project!.directory;
const files = useWorkspaceFiles(directory);
const data = ref<ProductionData>();
const loading = ref(true);
const ready = ref(false);
const busy = ref(false);
const assembling = ref(false);
const assemblyPanel = ref<InstanceType<typeof episodeAssembly>>();
const saving = ref(false);
const saveError = ref("");
const conflict = ref(false);
const savedText = ref("");
const dirty = computed(() => !!data.value && serialize() !== savedText.value);
const section = ref<"episodes" | "characters" | "scenes">("episodes");
const tabs = [{ value: "episodes", label: "集数与分镜", icon: IconMovie }, { value: "characters", label: "角色", icon: IconUsers }, { value: "scenes", label: "场景", icon: IconPhoto }] as const;
const selectedEpisodeId = ref("");
const episode = computed(() => data.value?.episodes.find(episode => episode.id === selectedEpisodeId.value));
const expandedShots = ref<string[]>([]);
const nodes = ref<DocumentNode[]>([]);
const nodesLoading = ref(false);
const nodesError = ref("");
const imageNodes = computed(() => nodes.value.filter(node => ["remote-imageNode", "remote-imageGenerationNode"].includes(node.nodeType ?? "")));
const imageGenerationNodes = computed(() => nodes.value.filter(node => node.nodeType === "remote-imageGenerationNode" && (!episode.value?.canvasPath || node.canvasPath === episode.value.canvasPath)));
const videoGenerationNodes = computed(() => nodes.value.filter(node => node.nodeType === "remote-videoGenerationNode" && (!episode.value?.canvasPath || node.canvasPath === episode.value.canvasPath)));
const lifetime = new AbortController();
let disk: TextSnapshot | undefined;
let pendingSave = Promise.resolve();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

function serialize() { return `${JSON.stringify(data.value, null, 2)}\n`; }
function checkDirectory() {
  lifetime.signal.throwIfAborted();
  if (directory !== workspace.project?.directory) throw new Error("工作目录已切换，请重新打开制作面板");
}
async function run(action: () => Promise<unknown>) {
  try { await action(); } catch (error) { ElMessage.error(documentError(error)); }
}
async function flushSave() {
  clearTimeout(saveTimer);
  const next = pendingSave.catch(() => {}).then(async () => {
    if (disposed || !ready.value || !data.value || !dirty.value) return;
    if (conflict.value) throw new Error("制作记录存在保存冲突，请先下载草稿，再重新读取后合并修改");
    saving.value = true;
    try {
      while (dirty.value && !disposed) {
        checkDirectory();
        parseProduction(data.value);
        const text = serialize();
        if (new TextEncoder().encode(text).byteLength > productionMaxBytes) throw new Error("制作记录超过 8 MB，请拆分项目");
        if (disk) {
          const revision = await files.writeTextSnapshot(productionPath, text, disk);
          disk = { ...disk, revision, text };
        } else {
          await files.write(productionPath, text, true);
          const snapshot = await files.readTextSnapshot(productionPath, { maxBytes: productionMaxBytes });
          if (snapshot.text !== text) throw Object.assign(new Error("制作记录已被其他窗口修改，当前草稿已保留"), { productionConflict: true });
          disk = snapshot;
        }
        savedText.value = text;
      }
      saveError.value = "";
    } catch (error) {
      conflict.value = axios.isAxiosError(error) && error.response?.status === 409 || !!(error as { productionConflict?: boolean })?.productionConflict;
      saveError.value = documentError(error);
      throw error;
    } finally { saving.value = false; }
  });
  pendingSave = next;
  return next;
}
watch(data, () => {
  clearTimeout(saveTimer);
  if (!ready.value || loading.value || conflict.value || !dirty.value) return;
  saveTimer = setTimeout(() => { void flushSave().catch(() => {}); }, 600);
}, { deep: true });

async function load() {
  loading.value = true;
  ready.value = false;
  clearTimeout(saveTimer);
  await pendingSave.catch(() => {});
  try {
    checkDirectory();
    const { entries } = await files.list("", lifetime.signal);
    const snapshot = entries.some(entry => entry.path === productionPath)
      ? await files.readTextSnapshot(productionPath, { maxBytes: productionMaxBytes, signal: lifetime.signal }) : undefined;
    checkDirectory();
    const loaded = snapshot ? parseProduction(JSON.parse(snapshot.text)) : emptyProduction();
    disk = snapshot;
    data.value = loaded;
    savedText.value = serialize();
    conflict.value = false;
    saveError.value = "";
    const requestedEpisode = typeof route.query.episodeId === "string" ? route.query.episodeId : selectedEpisodeId.value;
    selectedEpisodeId.value = loaded.episodes.some(episode => episode.id === requestedEpisode) ? requestedEpisode : loaded.episodes[0]?.id ?? "";
    ready.value = true;
  } catch (error) { if (!disposed) saveError.value = documentError(error); }
  finally { loading.value = false; }
}
async function reload() {
  if (dirty.value && !await confirm(t`重新读取会替换当前未保存修改。请先下载草稿，确认继续？`)) return;
  await load();
  await run(refreshNodes);
}
async function refreshNodes() {
  if (nodesLoading.value) return;
  nodesLoading.value = true;
  nodesError.value = "";
  try {
    const errors: string[] = [];
    const loaded = await props.readNodes(directory, { signal: lifetime.signal, onError: (path, error) => errors.push(`${path}: ${documentError(error)}`) });
    checkDirectory();
    nodes.value = loaded;
    nodesError.value = errors.join("；");
  } catch (error) { if (!disposed) nodesError.value = documentError(error); }
  finally { nodesLoading.value = false; }
}
function nodeKey(node: DocumentNode) { return referenceKey({ canvasPath: node.canvasPath, nodeId: node.nodeId }); }
function nodeLabel(node: DocumentNode) { return `${node.canvasPath.replace(/\.json$/i, "")} / ${node.label}`; }
function missingReference(reference: NodeReference) { return !nodes.value.some(node => nodeKey(node) === referenceKey(reference)); }
function findReference(key: string): NodeReference | null {
  const node = nodes.value.find(node => nodeKey(node) === key);
  return node ? { canvasPath: node.canvasPath, nodeId: node.nodeId } : null;
}
function bindShotNode(shot: ProductionShot, kind: "image" | "video", key: string) {
  const reference = findReference(key);
  if (reference && episode.value) {
    if (episode.value.canvasPath && episode.value.canvasPath !== reference.canvasPath) { ElMessage.warning(t`请选择本集画布中的生成节点`); return; }
    episode.value.canvasPath = reference.canvasPath;
  }
  shot[kind] = reference;
}
function moveItem<T>(items: T[], index: number, direction: number) {
  const target = index + direction;
  if (target < 0 || target >= items.length) return;
  const [item] = items.splice(index, 1);
  items.splice(target, 0, item!);
}
function addEpisode() {
  const entry: ProductionEpisode = { id: crypto.randomUUID(), name: t`第${data.value!.episodes.length + 1}集`, description: "", scriptPath: "", canvasPath: "", shots: [] };
  data.value!.episodes.push(entry);
  selectedEpisodeId.value = entry.id;
}
function addShot() {
  if (!episode.value) return;
  const shot: ProductionShot = { id: crypto.randomUUID(), name: t`镜头${episode.value.shots.length + 1}`, prompt: "", camera: "", dialogue: "", characterIds: [], sceneId: "", image: null, video: null, references: [] };
  episode.value.shots.push(shot);
  expandedShots.value = [shot.id];
}
function addEntity() {
  if (section.value === "episodes") return;
  const items = data.value![section.value];
  items.push({ id: crypto.randomUUID(), name: section.value === "characters" ? t`角色${items.length + 1}` : t`场景${items.length + 1}`, description: "", reference: null });
}
function confirm(message: string) {
  return ElMessageBox.confirm(message, t`确认操作`, { type: "warning", confirmButtonText: t`继续`, cancelButtonText: t`取消`, closeOnClickModal: false }).then(() => true, () => false);
}
async function removeEpisode(entry: ProductionEpisode) {
  if (!await confirm(t`移除“${entry.name}”的集数与分镜记录？关联的剧本、画布和素材文件会保留。`)) return;
  data.value!.episodes = data.value!.episodes.filter(episode => episode.id !== entry.id);
  if (selectedEpisodeId.value === entry.id) selectedEpisodeId.value = data.value!.episodes[0]?.id ?? "";
}
async function removeShot(shot: ProductionShot) {
  const target = episode.value;
  if (!target || !await confirm(t`移除“${shot.name}”的分镜记录？画布节点和素材文件会保留。`)) return;
  target.shots = target.shots.filter(item => item.id !== shot.id);
}
async function removeEntity(entity: ProductionEntity) {
  const target = section.value;
  if (target === "episodes") return;
  const used = data.value!.episodes.some(episode => episode.shots.some(shot => shot.characterIds.includes(entity.id) || shot.sceneId === entity.id));
  if (used) { ElMessage.warning(t`该设定已被分镜使用，请先在分镜中取消关联`); return; }
  if (await confirm(t`移除“${entity.name}”的设定记录？参考图节点和素材文件会保留。`)) data.value![target] = data.value![target].filter(item => item.id !== entity.id);
}
async function withOperation(action: () => Promise<void>) {
  if (busy.value || assembling.value) return;
  busy.value = true;
  try { checkDirectory(); await flushSave(); await action(); }
  catch (error) { ElMessage.error(documentError(error)); }
  finally { busy.value = false; }
}
function openScript(target?: ProductionEpisode) {
  return withOperation(async () => {
    const record = target ?? data.value!;
    if (!record.scriptPath) {
      const path = target ? `episode${target.id.replaceAll("-", "")}Script.md` : "storyScript.md";
      try { await files.write(path, "", true); }
      catch (error) { if (!axios.isAxiosError(error) || error.response?.status !== 409 || error.response.data?.data?.code !== "EEXIST") throw error; }
      checkDirectory();
      record.scriptPath = path;
      await flushSave();
    }
    await props.openDocument(directory, record.scriptPath);
  });
}
function openEpisodeCanvas(target: ProductionEpisode) {
  return withOperation(async () => {
    const context = await props.getCanvas(directory, target.canvasPath || undefined, `episode${target.id.replaceAll("-", "")}`);
    if (!target.canvasPath) { target.canvasPath = context.id; await flushSave(); }
  });
}
function openReference(reference: NodeReference) {
  return withOperation(() => props.focusNode(directory, reference.canvasPath, reference.nodeId));
}
async function prepareShot(shot: ProductionShot) {
  const target = episode.value;
  if (!target || !data.value) return;
  if ((shot.image || shot.video) && !await confirm(t`将用当前分镜更新关联节点的提示词与参考连线，画布中的提示词编辑会被替换。继续？`)) return;
  await withOperation(async () => {
    await prepareShotCanvas({ data: data.value!, episode: target, shot, directory, getCanvas: props.getCanvas, save: flushSave, signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(120000)]) });
    ElMessage.success(t`镜头节点已就绪，请在画布选择模型后生成`);
    await refreshNodes();
  });
}
async function copyPrompt(shot: ProductionShot) { await writeClipboardText(shotPrompt(data.value!, shot)); ElMessage.success(t`提示词已复制`); }
async function downloadDraft() { await saveFile(new Blob([serialize()], { type: "application/json" }), "productionDraft.json"); }
async function syncFilePaths(path: string, target: string) {
  if (!data.value) return;
  const caseFold = /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(directory);
  const identity = (value: string) => caseFold ? value.toLowerCase() : value;
  path = path.replaceAll("\\", "/");
  target = target.replaceAll("\\", "/");
  const renamed = (value: string) => identity(value) === identity(path) || identity(value).startsWith(`${identity(path)}/`) ? `${target}${value.slice(path.length)}` : value;
  const updateReference = (reference: NodeReference | null) => { if (reference) reference.canvasPath = renamed(reference.canvasPath); };
  data.value.scriptPath = renamed(data.value.scriptPath);
  for (const entity of [...data.value.characters, ...data.value.scenes]) updateReference(entity.reference);
  for (const episode of data.value.episodes) {
    episode.scriptPath = renamed(episode.scriptPath);
    episode.canvasPath = renamed(episode.canvasPath);
    if (episode.assembly) {
      episode.assembly.musicPath = renamed(episode.assembly.musicPath);
      if (episode.assembly.latest) {
        episode.assembly.latest.videoPath = renamed(episode.assembly.latest.videoPath);
        episode.assembly.latest.subtitlesPath = renamed(episode.assembly.latest.subtitlesPath);
      }
    }
    for (const shot of episode.shots) {
      updateReference(shot.image);
      updateReference(shot.video);
      updateReference(shot.voice ?? null);
      if (shot.edit) {
        shot.edit.videoPath = renamed(shot.edit.videoPath);
        shot.edit.voicePath = renamed(shot.edit.voicePath);
      }
      for (const binding of shot.references) updateReference(binding.source);
    }
  }
  await flushSave();
}
function preventUnload(event: BeforeUnloadEvent) { if (dirty.value || busy.value || assembling.value || saving.value) { event.preventDefault(); event.returnValue = ""; } }
onMounted(() => { window.addEventListener("beforeunload", preventUnload); void load(); });
watch(() => props.active && ready.value, active => { if (active) void refreshNodes(); });
onScopeDispose(() => { disposed = true; clearTimeout(saveTimer); lifetime.abort(); window.removeEventListener("beforeunload", preventUnload); });
defineExpose({ flushSave, syncFilePaths, cancelSave: () => { clearTimeout(saveTimer); }, busy: computed(() => busy.value || assembling.value) });
</script>

<style scoped lang="scss">
.productionPanel {
  box-sizing: border-box;
  position: absolute;
  inset: 0;
  width: calc(100% - var(--agentWidth, 0px));
  padding: 76px 28px 80px;
  overflow: auto;
  color: var(--el-text-color-primary);
  background: var(--el-bg-color);
  container: production / inline-size;
  .productionHeader {
    display: flex; justify-content: space-between; align-items: center; gap: 16px; margin: 0 auto 24px; max-width: 1320px;
    .projectName { color: var(--el-color-primary); font-size: 12px; }
    h1 { margin: 6px 0; font-size: 26px; letter-spacing: 1px; }
    p { margin: 0; color: var(--el-text-color-secondary); font-size: 13px; }
    .headerActions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; .el-button { margin: 0; } .saveState { color: var(--el-text-color-secondary); font-size: 12px; } }
  }
  .errorBanner { display: flex; gap: 12px; align-items: center; justify-content: space-between; padding: 12px 16px; margin: 0 auto 20px; max-width: 1288px; border: 1px solid var(--el-color-danger-light-7); border-radius: 8px; background: var(--el-color-danger-light-9); color: var(--el-color-danger); font-size: 13px; overflow-wrap: anywhere; }
  .loadingState { text-align: center; padding: 60px; }
  .productionBody {
    min-width: 0; padding: 0; margin: 0 auto; max-width: 1320px; border: 0;
    .storySummary { display: flex; align-items: flex-start; gap: 12px; padding: 18px; border: 1px solid var(--el-border-color-light); border-radius: 12px; background: var(--el-fill-color-extra-light); .el-input { flex: 1; } }
    .productionTabs {
      display: flex; gap: 24px; margin: 20px 0; border-bottom: 1px solid var(--el-border-color-light);
      button { display: flex; align-items: center; gap: 8px; padding: 14px 2px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--el-text-color-secondary); font: inherit; font-size: 14px; cursor: pointer;
        &.selected { color: var(--el-color-primary); border-bottom-color: var(--el-color-primary); }
        span { padding: 2px 6px; border-radius: 5px; background: var(--el-fill-color); font-size: 11px; }
      }
    }
    .sectionHeading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; h2, h3 { margin: 0; font-size: 18px; overflow-wrap: anywhere; } .inlineActions { display: flex; flex-shrink: 0; gap: 8px; .el-button { margin: 0; } } }
    .emptyHint { padding: 24px 12px; color: var(--el-text-color-secondary); font-size: 13px; line-height: 1.8; }
    .fieldHint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; }
    .episodeLayout {
      display: grid; grid-template-columns: 210px minmax(0, 1fr); gap: 28px;
      .episodeSidebar {
        .listHeader { display: flex; justify-content: space-between; align-items: center; padding-bottom: 12px; font-size: 14px; }
        .episodeItem { margin-bottom: 8px; padding: 8px; border: 1px solid var(--el-border-color-light); border-radius: 10px;
          &.selected { border-color: var(--el-color-primary-light-5); background: var(--el-color-primary-light-9); }
          .episodeSelect { display: flex; align-items: center; gap: 12px; width: 100%; padding: 6px; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer;
            .episodeNumber { font-size: 20px; color: var(--el-text-color-placeholder); }
            .episodeLabel { min-width: 0; strong { display: block; overflow-wrap: anywhere; font-size: 13px; } small { display: block; margin-top: 5px; color: var(--el-text-color-secondary); font-size: 11px; } }
          }
          .itemActions { display: flex; justify-content: flex-end; .el-button { margin: 0; } }
        }
      }
      .episodeEditor { min-width: 0;
        .episodeForm { margin-bottom: 26px; }
        .shotHeading { padding-top: 18px; border-top: 1px solid var(--el-border-color-light); }
        .shotList {
          :deep(.el-collapse-item__header) { gap: 12px; min-height: 54px; }
          .shotNumber { color: var(--el-color-primary); font-variant-numeric: tabular-nums; }
          .shotName { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .shotStatus { color: var(--el-text-color-secondary); font-size: 11px; }
          .shotForm { padding: 12px 2px 8px;
            .shotToolbar { display: flex; align-items: center; gap: 4px; margin-bottom: 18px; .el-input { flex: 1; } .el-button { margin: 0; } }
            .fieldRow { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; }
            .shotActions { display: flex; flex-wrap: wrap; gap: 8px; .el-button { margin: 0; } }
          }
        }
      }
    }
    .entitySection {
      .entityGrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 18px; margin-top: 20px;
        .entityCard { min-width: 0; padding: 18px; border: 1px solid var(--el-border-color-light); border-radius: 12px; background: var(--el-bg-color-overlay);
          .entityTitle { display: flex; gap: 8px; margin-bottom: 18px; .el-input { flex: 1; } .el-button { margin: 0; } }
        }
      }
    }
    .productionFooter { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding-top: 24px; color: var(--el-text-color-secondary); font-size: 12px; .referenceError { color: var(--el-color-danger); overflow-wrap: anywhere; } }
    :deep(.el-select) { width: 100%; }
    :deep(.el-form-item__label) { color: var(--el-text-color-secondary); }
  }
  @container production (max-width: 760px) {
    .productionHeader { align-items: flex-start; flex-direction: column; }
    .productionBody .episodeLayout { grid-template-columns: 1fr; gap: 20px;
      .episodeSidebar { display: flex; gap: 8px; flex-wrap: wrap; .listHeader { width: 100%; padding-bottom: 0; } .episodeItem { width: 180px; } }
      .episodeEditor .shotList .shotForm .fieldRow { grid-template-columns: 1fr; gap: 0; }
    }
    .productionBody .sectionHeading { align-items: flex-start; flex-direction: column; }
  }
}
</style>
