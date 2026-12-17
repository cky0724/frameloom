<template>
  <main class="videoRecreationPage" aria-label="视频复刻">
    <particleBackdrop :count="44" />
    <header class="topbar">
      <h1>视频复刻</h1>
      <label class="projectSelect"><span>项目</span><el-select :modelValue="directory" :disabled="busy" @change="selectDirectory" placeholder="选择项目"><el-option v-for="project in projects" :key="project.directory" :value="project.directory" :label="project.name" /></el-select></label>
      <el-button :disabled="busy" :loading="picker?.selecting" @click="chooseProject">新建或选择项目</el-button>
      <label class="uploadButton" :class="{ disabled: !directory || busy }">导入参考视频<input type="file" accept="video/*,.mp4,.mov,.mkv,.webm,.avi" :disabled="!directory || busy" @change="uploadSource" /></label>
      <el-button :disabled="!directory || busy" @click="openBrowser">选择项目视频</el-button>
    </header>
    <el-dialog v-model="browserVisible" title="选择项目视频" width="min(520px, 94vw)">
      <el-button :disabled="!browserPath" @click="browse(browserPath.split('/').slice(0, -1).join('/'))">上一级</el-button> {{ browserPath || '项目根目录' }}
      <div class="fileEntries"><el-button v-for="item in browserEntries" :key="item.path" text @click="item.type === 'directory' ? browse(item.path) : useSource(item.path)">{{ item.type === 'directory' ? '目录 · ' : '' }}{{ item.name }}</el-button></div>
    </el-dialog>
    <el-alert v-if="pageError" :title="pageError" type="error" :closable="false" showIcon />
    <div class="workspace">
      <aside class="taskList" aria-label="复刻任务">
        <h2>最近任务</h2>
        <el-empty v-if="!tasks.length" description="" :imageSize="48" />
        <button v-for="item in tasks" :key="item.id" class="taskItem" :class="{ selected: item.id === task?.id }" type="button" @click="openTask(item.id)">
          <span>{{ item.name }}</span><span class="taskMeta">{{ stateLabel(item) }} · {{ new Date(item.updatedAt).toLocaleDateString() }}</span>
        </button>
      </aside>
      <section v-if="task" class="taskPanel" aria-label="任务详情">
        <div class="taskHeader"><div><h2>{{ task.name }}</h2><p>{{ task.source.path }} · {{ formatDuration(task.source.duration ?? 0) }} · {{ task.source.width }}×{{ task.source.height }} · {{ formatBytes(task.source.size) }}</p></div><el-tag :type="task.state === 'analyzed' ? 'success' : task.state === 'interrupted' ? 'warning' : 'info'">{{ stateLabel(task) }}</el-tag></div>
        <el-steps :active="task.handedOff ? 5 : task.state === 'complete' ? 4 : task.scenes.length ? 2 : 0" finishStatus="success" simple><el-step title="参考视频" /><el-step title="镜头拆解" /><el-step title="分镜编辑" /><el-step title="生成素材" /><el-step title="制作台" /></el-steps>
        <div class="sourceSection">
          <div class="sectionHeading"><h3>参考视频</h3><span>限 180 秒 / 100 MiB</span></div>
          <video v-if="sourceUrl" class="sourcePreview" :src="sourceUrl" controls preload="metadata" />
          <p>原音轨：{{ task.source.hasAudio ? "有" : "无" }} · {{ task.source.frameRate?.toFixed(2) }} fps · {{ task.scenes.length ? task.scenes.length + " 个候选镜头" : "镜头数待检测" }}</p>
          <el-button type="primary" :loading="analyzing" :disabled="busy || !task || task.scenes.length > 0" @click="analyzeSource">{{ task.scenes.length ? "拆解已完成" : task.analysisRevision > 0 && !analyzing ? "重新拆解" : "拆解视频" }}</el-button>
          <el-button v-if="analyzing" type="danger" @click="analysisController?.abort()">取消拆解</el-button>
          <p v-if="analysisProgress" role="status">{{ analysisProgress }}</p><p v-if="task.analysisError" class="errorText">{{ task.analysisError }}</p>
          <p v-if="task.state === 'analyzing' && !analyzing">若另一个页面仍在拆解，请等待完成后重新打开任务；确认已中断后，可重新拆解。源文件与已生成的素材会保留。</p>
          <p v-if="task.state === 'failed' && !task.scenes.length">可在此任务中重新拆解。源视频和先前提取的关键帧会保留。</p>
        </div>
        <faceSwapPanel :key="`${directory}:${task.id}:${task.source.sha256}`" :directory="directory" :task="task" :mimeType="mediaType(task.source.path)" />
        <template v-if="task.scenes.length">
          <div class="planSection">
          <div class="sectionHeading"><h3>镜头拆解与新版本策划</h3><span>{{ sameEdits() ? "已保存" : "有未保存的修改" }} · 目标总时长 {{ totalTargetDuration }} 秒</span></div>
            <fieldset :disabled="busy || locked"><div class="globalFields"><el-input v-model="task.name" maxlength="120" aria-label="作品名称" placeholder="作品名称" /><el-input v-model="task.theme" type="textarea" :rows="2" maxlength="4000" aria-label="新主题" placeholder="新主题、角色或产品说明" /><el-input v-model="task.style" maxlength="2000" aria-label="视觉风格" placeholder="视觉风格" /><el-select v-model="task.ratio" aria-label="画幅"><el-option label="竖屏 9:16" value="9:16" /><el-option label="横屏 16:9" value="16:9" /><el-option label="方形 1:1" value="1:1" /></el-select></div>
              <label>对白／字幕语言 <input v-model="task.language" maxlength="120" /></label>
              <label>角色／产品参考图 <input type="file" accept="image/jpeg,image/png,image/webp" @change="setReference" /></label>
              <span v-if="task.reference">{{ task.reference.path }} · {{ formatBytes(task.reference.size) }} <el-button link :disabled="busy || locked" @click="removeReference">取消引用</el-button></span>
              <label>视频模型 <select :value="task.model ? getNodeModelKey(task.model) : ''" @change="selectModel"><option value="">选择型号</option><option v-for="model in mediaModels" :key="getNodeModelKey(model)" :value="getNodeModelKey(model)">{{ model.providerLabel }} / {{ model.label }}</option></select></label>
              <label v-if="chosenModel">生成模式 <select :value="modeKey(task.mode)" @change="selectMode"><option v-for="mode in modeOptions" :key="modeKey(mode)" :value="modeKey(mode)">{{ modeLabel(mode) }}</option></select></label>
              <label>清晰度 <select v-model="task.resolution"><option value="">模型默认</option><option v-for="size in resolutions" :key="size">{{ size }}</option></select></label>
              <label v-if="chosenModel?.audio === 'optional'"><input v-model="task.generateAudio" type="checkbox" />生成声音</label>
              <label>画面理解模型 <select v-model="visionSelection"><option value="">{{ visionModels.length ? '选择型号' : '无已确认支持图片的型号' }}</option><option v-for="model in visionModels" :key="getNodeModelKey(model)" :value="getNodeModelKey(model)">{{ model.providerLabel }} / {{ model.label }}</option></select></label>
              <p v-if="visionModel" class="fieldNotice">图像分析仅发送所选关键帧给 {{ visionModel.providerLabel }} / {{ visionModel.label }}。{{ visionModel.priceLabel || "按当前平台文本模型费率计费；此处未提供精确价格。" }}</p>
            </fieldset>
            <div class="sceneList">
              <article v-for="scene in task.scenes" :key="scene.id" class="sceneRow">
                <div class="sceneVisual"><img v-if="frameUrl(scene)" :src="frameUrl(scene)" :alt="`镜头 ${scene.index} 关键帧`" /><div><strong>镜头 {{ scene.index }}</strong><span>{{ formatDuration(scene.sourceStart) }}–{{ formatDuration(scene.sourceEnd) }} · {{ (scene.sourceEnd - scene.sourceStart).toFixed(2) }} 秒</span><label>起点<input type="number" :value="scene.sourceStart.toFixed(2)" step="0.04" min="0" :disabled="busy || locked" @change="editBoundary(scene.index - 1, 'start', $event)" /></label><label>终点<input type="number" :value="scene.sourceEnd.toFixed(2)" step="0.04" :max="task.source.duration" :disabled="busy || locked" @change="editBoundary(scene.index - 1, 'end', $event)" /></label><el-button link :disabled="busy || locked" @click="refreshKeyframe(scene.index - 1)">重新提取关键帧</el-button></div></div>
                <fieldset class="sceneFields" :disabled="busy || locked"><el-input v-model="scene.description" type="textarea" :rows="2" maxlength="6000" aria-label="新画面描述" placeholder="新画面描述" /><el-input v-model="scene.dialogue" maxlength="2000" aria-label="对白" placeholder="对白或旁白" /><el-input v-model="scene.camera" maxlength="1000" aria-label="运镜" placeholder="运镜" /><el-input v-model="scene.prompt" type="textarea" :rows="3" maxlength="10000" aria-label="生成提示词" placeholder="生成提示词" /><label>目标时长 <select v-model.number="scene.targetDuration"><option v-for="seconds in durations" :key="seconds" :value="seconds">{{ seconds }} 秒</option></select></label><div class="sceneActions"><el-button :disabled="busy" @click="splitScene(scene.index - 1)">拆分镜头</el-button><el-button :disabled="busy || task.scenes.length <= 1" @click="mergeScene(scene.index - 1)">合并后一源镜头</el-button><el-button :disabled="scene.index === 1" @click="moveScene(scene.index - 1, -1)">上移</el-button><el-button :disabled="scene.index === task.scenes.length" @click="moveScene(scene.index - 1, 1)">下移</el-button></div></fieldset>
                <div class="sceneGeneration">
                  <el-button :disabled="busy || locked || !visionSelection || ['submitting', 'running'].includes(scene.visionAttempt?.state ?? '')" @click="describeScene(scene)">{{ scene.visionAttempt?.state === 'running' ? '画面分析中' : '分析该关键帧' }}</el-button>
                  <el-button v-if="scene.visionAttempt?.suggestion" :disabled="busy || locked || scene.visionAttempt.frameSha256 !== scene.keyframeSha256" @click="applyVisionSuggestion(scene)">查看并采用分析建议</el-button>
                  <p v-if="scene.visionAttempt" class="fieldNotice">画面分析：{{ visionAttemptStates[scene.visionAttempt.state] }}{{ scene.visionAttempt.error ? ` · ${scene.visionAttempt.error}` : '' }}</p>
                  <el-button :disabled="busy || locked || !chosenModel || !task.theme.trim()" @click="submitScene(scene)">{{ recreationOutput(scene) ? '重新生成并确认费用' : '报价并生成本镜头' }}</el-button>
                  <template v-if="pending(scene)"><el-button :disabled="busy" @click="recover(scene)">查询原任务</el-button><el-button :disabled="!canCancel(scene)" @click="cancelScene(scene)">取消生成</el-button></template>
                  <details v-if="scene.attempts.length"><summary>生成记录 · {{ attemptStates[scene.attempts.at(-1)!.state] }}</summary><p v-for="a in scene.attempts" :key="a.taskId">{{ attemptStates[a.state] }} · {{ a.taskId }} {{ a.error }} <el-button v-if="a.output" link @click="previewOutput(a.output)">预览此版</el-button></p></details>
                </div>
              </article>
            </div>
            <el-button :disabled="busy || locked || sameEdits()" @click="run(saveEdit)">保存修改</el-button>
            <el-button v-if="!task.handedOff" type="primary" :disabled="busy || task.scenes.some(scene => pending(scene) || !recreationOutput(scene))" @click="transfer">确认转入制作台</el-button>
            <el-button v-else type="primary" @click="openProduction">打开制作台</el-button>
          </div>
        </template>
        <el-dialog v-model="previewVisible" title="镜头预览" destroyOnClose @closed="closePreview"><video v-if="previewUrl" :src="previewUrl" controls /></el-dialog>
      </section>
      <el-empty v-else class="emptyPanel" description="选择项目并导入一条参考视频，开始创建复刻任务" />
    </div>
    <workspacePicker ref="picker" hideTrigger />
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";
import { onBeforeRouteUpdate, onBeforeRouteLeave, useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import { createBrowserFfmpeg } from "@toonflow/ffmpeg/browser";
import { analyzeVideo, probeVideo, runFfmpeg } from "@toonflow/node-frame-analysis/videoAnalysis";
import type { FfprobeData } from "@toonflow/nodes-scaffold/runtime";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import particleBackdrop from "@/components/particleBackdrop.vue";
import { useWorkspaceStore } from "@/stores/workspace";
import { currentUser, publicWeb } from "@/stores/multiTenant";
import http from "@/lib/http";
import { documentError } from "@/pages/workspace/panels/document/documentSession";
import { getNodeModelIdentity, getNodeModelKey, findNodeModel, useNodeAi, type NodeMediaModel, type NodeAiModel, type NodeVideoRequest, type NodeMediaTaskStatus } from "@toonflow/nodes-scaffold/nodeAi";
import { z } from "@toonflow/nodes-scaffold/nodeTools";
import { handoffRecreation } from "./recreationHandoff";
import faceSwapPanel from "./faceSwapPanel.vue";
import workspacePicker from "./workspacePicker.vue";
import { emptyVideoRecreationTask, recreationPrompt, recreationOutput, videoRecreationSchema, type VideoRecreationScene, type VideoRecreationTask } from "./videoRecreationData";

type WorkspaceEntry = { name: string; path: string; type: "file" | "directory" };
type VideoRecreationMode = NonNullable<VideoRecreationTask["mode"]>;
type VideoRequestModel = Pick<NodeMediaModel, "providerId" | "modelId" | "routeId" | "audio" | "durationResolutionMap">;
const workspace = useWorkspaceStore();
const picker = ref<InstanceType<typeof workspacePicker>>();
const projects = computed(() => workspace.projectList.filter(project => !accountRoot.value || normalizePath(project.directory) !== normalizePath(accountRoot.value)));
const directory = ref("");
const accountRoot = ref("");
const tasks = ref<VideoRecreationTask[]>([]);
const task = ref<VideoRecreationTask>();
const revision = ref("");
const loading = ref(false);
const analyzing = ref(false);
const extracting = ref(false);
const switching = ref(false);
const pageError = ref("");
const analysisProgress = ref("");
const analysisController = ref<AbortController>();
const browserVisible = ref(false);
const browserPath = ref("");
const browserEntries = ref<WorkspaceEntry[]>([]);
const sourceUrl = ref("");
const router = useRouter();
const ai = useNodeAi();
const lifetime = new AbortController();
const mediaModels = ref<NodeMediaModel[]>([]);
const visionModels = ref<NodeAiModel[]>([]);
const visionSelection = ref("");
const previewVisible = ref(false);
const previewUrl = ref("");
const working = ref(false);
const busy = computed(() => loading.value || analyzing.value || extracting.value || switching.value || working.value);
const locked = computed(() => !!task.value && (task.value.handedOff || task.value.scenes.some(scene => pending(scene))));
const chosenModel = computed(() => task.value?.model ? findNodeModel(mediaModels.value, task.value.model) : undefined);
const modeOptions = computed(() => chosenModel.value?.mode?.filter(isSupportedMode) ?? []);
const durations = computed(() => [...new Set(chosenModel.value?.durationResolutionMap?.flatMap(item => item.duration) ?? [])].filter(value => Number.isInteger(value) && value >= 5 && value <= 600).sort((a, b) => a - b));
const totalTargetDuration = computed(() => task.value?.scenes.reduce((total, scene) => total + scene.targetDuration, 0) ?? 0);
const resolutions = computed(() => {
  const scenes = task.value?.scenes ?? [];
  const ranges = chosenModel.value?.durationResolutionMap ?? [];
  return [...new Set(ranges.filter(item => !scenes.length || scenes.every(scene => item.duration.includes(scene.targetDuration)))
    .flatMap(item => item.resolution))].sort((a, b) => (Number.parseFloat(a) || Infinity) - (Number.parseFloat(b) || Infinity));
});
const visionModel = computed(() => findNodeModel(visionModels.value, visionSelection.value));
let stored = "";
let openingProduction = false;
const visioning = ref(false);
const transferring = ref(false);
type MediaLease = { url: Promise<string>; release(): void };
let sourceLease: MediaLease | undefined;
let frameLeases: MediaLease[] = [];
let previewLease: MediaLease | undefined;
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)); }
function pending(scene: VideoRecreationScene) { return scene.attempts.findLast(item => ["submitting", "running", "interrupted", "cancelling"].includes(item.state)); }
function sameEdits() { return !task.value || JSON.stringify(task.value) === stored; }

function normalizePath(path: string) { return path.replaceAll("\\", "/").replace(/\/$/, "").toLowerCase(); }
function formatDuration(value: number) { return `${Math.floor(value / 60).toString().padStart(2, "0")}:${(value % 60).toFixed(2).padStart(5, "0")}`; }
function formatBytes(value: number) { return value < 1024 * 1024 ? `${(value / 1024).toFixed(0)} KiB` : `${(value / 1024 / 1024).toFixed(1)} MiB`; }
function frameUrl(scene: VideoRecreationScene) { return frameUrls.value[scene.keyframePath] ?? ""; }
const frameUrls = ref<Record<string, string>>({});
const attemptStates: Record<VideoRecreationScene["attempts"][number]["state"], string> = { submitting: "提交结果待核对", running: "生成中", cancelling: "取消中", interrupted: "待核对", succeeded: "成功", failed: "失败", cancelled: "已取消", superseded: "旧版本" };
const visionAttemptStates: Record<NonNullable<VideoRecreationScene["visionAttempt"]>["state"], string> = { submitting: "提交中", running: "分析中", interrupted: "结果待核对", succeeded: "建议已保存", failed: "失败" };
function isSupportedMode(value: unknown): value is VideoRecreationMode {
  if (typeof value === "string") return ["text", "singleImage", "endFrameOptional", "startFrameOptional"].includes(value);
  return Array.isArray(value) && value.length > 0 && value.length <= 3 && value.every(item => {
    const match = /^(image|video|audio)Reference:(\d+)$/.exec(String(item));
    return !!match && Number(match[2]) >= 1 && Number(match[2]) <= 256;
  });
}
function modeKey(value: unknown) { return JSON.stringify(value ?? ""); }
function modeLabel(value: VideoRecreationMode) {
  if (typeof value === "string") return ({ text: "纯文本", singleImage: "单张参考图", endFrameOptional: "可选参考帧", startFrameOptional: "可选起始帧" })[value] ?? value;
  return `图片参考 · 最多 ${value.find(item => item.startsWith("imageReference:"))?.split(":")[1] ?? 0} 张`;
}
function stateLabel(value: VideoRecreationTask) {
  if (value.handedOff) return "已转入制作台";
  if (value.scenes.some(scene => pending(scene))) return "生成中 / 待核对";
  if (value.scenes.some(scene => scene.attempts.at(-1)?.state === "failed")) return "有镜头生成失败";
  return ({ ready: "待拆解", analyzing: analyzing.value && task.value?.id === value.id ? "拆解中" : "拆解未确认完成", analyzed: "分镜编辑中", generating: "生成中", interrupted: "待恢复", complete: "素材已齐", handoff: "交接待确认", failed: "拆解失败", cancelled: "已取消" })[value.state];
}
function mediaType(name: string) {
  const extension = name.split(".").at(-1)?.toLowerCase();
  return ({ mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm", avi: "video/x-msvideo" } as Record<string, string>)[extension ?? ""];
}
function expectedEntryCode(error: unknown) {
  const value = error as { code?: string; response?: { status?: number; data?: { code?: string; data?: { code?: string } } } };
  return value.response?.data?.data?.code ?? value.code;
}
function parseProbe(data: FfprobeData, path: string, sha: string, size: number): VideoRecreationTask["source"] {
  const stream = data.streams.find(item => item.codec_type === "video" && !item.disposition?.attached_pic);
  if (!stream?.width || !stream.height) throw new Error("素材没有可读取的视频画面");
  const streamData = stream as typeof stream & { side_data_list?: { rotation?: number }[] };
  const rotation = Number(streamData.side_data_list?.find(item => item.rotation !== undefined)?.rotation ?? stream.tags?.rotate ?? 0);
  const offset = Math.max(0, (Number(stream.start_time) || 0) - (Number(data.format.start_time) || 0));
  const duration = Number(stream.duration) > 0 ? Number(stream.duration) : Number(data.format.duration) - offset;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 180) throw new Error("参考视频时长必须在 180 秒以内");
  const rate = String(stream.avg_frame_rate || stream.r_frame_rate || "25/1").split("/").map(Number);
  const frameRate = rate[0]! / (rate[1] || 1);
  if (stream.width * stream.height > 3840 * 2160 || frameRate > 60) throw new Error("首版支持最高 4K、60 fps 的参考片，请先缩小视频");
  const swapped = Math.abs(rotation % 180) === 90;
  return {
    path, sha256: sha, size, duration, width: swapped ? stream.height : stream.width,
    height: swapped ? stream.width : stream.height, hasAudio: data.streams.some(item => item.codec_type === "audio"),
    frameRate: Number.isFinite(frameRate) && frameRate > 0 ? frameRate : 25,
    streamIndex: stream.index, offset,
  };
}
function digest(bytes: ArrayBuffer) {
  return crypto.subtle.digest("SHA-256", bytes).then(value => [...new Uint8Array(value)].map(byte => byte.toString(16).padStart(2, "0")).join(""));
}
function assertWorkspacePath(path: string) {
  if (!path || path.length > 4096 || /[\\:\x00-\x1f]/.test(path) || path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === "..")) throw new Error("素材路径不是工作区内的相对路径");
}
async function fingerprintFile(path: string, mimeType: string, maxBytes = 100 * 1024 * 1024) {
  assertWorkspacePath(path);
  const bytes = await useWorkspaceFiles(directory.value).read(path, maxBytes);
  if (!bytes.byteLength) throw new Error("素材文件为空：" + path);
  return { path, mimeType, size: bytes.byteLength, sha256: await digest(bytes) };
}
async function verifyFile(file: { path: string; size: number; sha256: string }, label: string, maxBytes = 100 * 1024 * 1024) {
  const current = await fingerprintFile(file.path, "", maxBytes);
  if (current.size !== file.size || current.sha256 !== file.sha256) throw new Error(`${label}已缺失或发生变化：${file.path}`);
}
function closePreview() {
  previewLease?.release();
  previewLease = undefined;
  previewUrl.value = "";
}
function releaseMedia() {
  closePreview();
  sourceLease?.release();
  sourceLease = undefined;
  for (const lease of frameLeases) lease.release();
  frameLeases = [];
  sourceUrl.value = "";
  frameUrls.value = {};
}
async function loadMediaUrls(value: VideoRecreationTask, targetDirectory = directory.value) {
  releaseMedia();
  const files = useWorkspaceFiles(targetDirectory);
  sourceLease = files.acquireUrl(value.source.path, mediaType(value.source.path) ?? "video/mp4");
  sourceUrl.value = await sourceLease.url;
  const frames = [...new Set(value.scenes.map(scene => scene.keyframePath))];
  const entries = await Promise.all(frames.map(async path => {
    const lease = files.acquireUrl(path, "image/jpeg");
    frameLeases.push(lease);
    return [path, await lease.url] as const;
  }));
  frameUrls.value = Object.fromEntries(entries);
}

async function previewOutput(output: NonNullable<VideoRecreationScene["attempts"][number]["output"]>) {
  try {
    await verifyFile(output, "生成结果");
    closePreview();
    previewLease = useWorkspaceFiles(directory.value).acquireUrl(output.path, output.mimeType);
    previewUrl.value = await previewLease.url;
    previewVisible.value = true;
  } catch (error) { pageError.value = documentError(error); }
}

function adopt(value: VideoRecreationTask, rev: string) {
  if (task.value?.id !== value.id) analysisProgress.value = "";
  task.value = value;
  stored = JSON.stringify(value);
  revision.value = rev;
  tasks.value = [clone(value), ...tasks.value.filter(item => item.id !== value.id)].sort((a, b) => b.updatedAt - a.updatedAt);
}
function restoreTask(value: VideoRecreationTask) {
  const restored = clone(value);
  let changed = false;
  // ACT: 拆解由发起页面执行，打开任务无法判断它是否仍在运行，不能代替它写入失败状态。
  for (const scene of restored.scenes) for (const attempt of scene.attempts) {
    if (["submitting", "running", "cancelling"].includes(attempt.state)) {
      attempt.state = "interrupted";
      attempt.error = "页面未能确认任务终态；请查询原任务，不会自动重提。";
      changed = true;
    }
  }
  const previousState = restored.state;
  if (restored.scenes.some(scene => pending(scene))) restored.state = "interrupted";
  else if (restored.scenes.length) restored.state = restored.scenes.every(recreationOutput) ? "complete" : "analyzed";
  return { value: restored, changed: changed || restored.state !== previousState };
}
async function reconcilePendingAttempts(value: VideoRecreationTask) {
  const attempts = value.scenes.flatMap(scene => scene.attempts
    .filter(attempt => ["submitting", "running", "cancelling", "interrupted"].includes(attempt.state))
    .map(attempt => ({ scene, attempt })));
  if (!attempts.length) return;
  for (let offset = 0; offset < attempts.length; offset += 100) {
    const batch = attempts.slice(offset, offset + 100);
    let statuses: NodeMediaTaskStatus[];
    try {
      statuses = await http<NodeMediaTaskStatus[]>({ method: "POST", url: "/api/ai/media/tasks/status",
        data: { directory: directory.value, taskIds: batch.map(item => item.attempt.taskId) }, signal: lifetime.signal });
    } catch (error) {
      for (const { attempt } of batch) {
        attempt.state = "interrupted";
        attempt.error = `无法核对原媒体任务；不会自动重提：${documentError(error)}`.slice(0, 4000);
      }
      continue;
    }
    const byId = new Map(statuses.map(status => [status.taskId, status]));
    for (const { scene, attempt } of batch) {
      const status = byId.get(attempt.taskId);
      const result = status?.result;
      const resultFile = result?.data?.length === 1 ? result.data[0] : undefined;
      if (result?.code === 200 && status?.state === "succeeded" && resultFile?.mediaType === "video"
        && typeof resultFile.mimeType === "string" && resultFile.mimeType.startsWith("video/")) {
        try {
          const output = await fingerprintFile(resultFile.path, resultFile.mimeType);
          for (const old of scene.attempts) if (old.state === "succeeded") old.state = "superseded";
          attempt.state = "succeeded";
          attempt.error = "";
          attempt.output = output;
          continue;
        } catch (error) {
          attempt.state = "interrupted";
          attempt.error = `原任务已完成，但结果文件无法核验：${documentError(error)}`.slice(0, 4000);
          continue;
        }
      }
      if (status?.state === "failed" || status?.state === "cancelled") {
        attempt.state = status.state;
        attempt.error = result?.message ?? "原媒体任务已终止";
      } else if (status?.state === "running") {
        attempt.state = "running";
        attempt.error = "";
      } else {
        attempt.state = "interrupted";
        attempt.error = result?.message ?? "无法确认原任务终态；请查询或取消原任务，不会自动重提";
      }
    }
  }
  value.state = value.scenes.some(scene => scene.attempts.some(attempt => ["submitting", "running", "cancelling", "interrupted"].includes(attempt.state)))
    ? value.scenes.some(scene => scene.attempts.some(attempt => attempt.state === "running")) ? "generating" : "interrupted"
    : value.scenes.every(recreationOutput) ? "complete" : "analyzed";
}
async function persist(value: VideoRecreationTask) {
  const snapshot = videoRecreationSchema.parse({ ...value, updatedAt: Date.now() });
  const result = await http<{ revision: number }>({ method: "POST", url: "/api/videoRecreation/save",
    data: { directory: directory.value, taskId: snapshot.id, expectedRevision: Number(revision.value) || 0, snapshot }, signal: lifetime.signal });
  adopt(snapshot, String(result.revision));
  return String(result.revision);
}
function sceneInputs(t: VideoRecreationTask, s: VideoRecreationScene) {
  return JSON.stringify([recreationPrompt(t, s), t.model, t.mode, t.ratio, t.resolution, t.generateAudio, t.reference, s.sourceStart, s.sourceEnd, s.keyframePath, s.targetDuration]);
}
async function saveEdit() {
  if (!task.value || sameEdits()) return;
  const previous: VideoRecreationTask = JSON.parse(stored);
  const next = clone(task.value);
  for (const scene of next.scenes) {
    const old = previous.scenes.find(s => s.id === scene.id);
    if (old && sceneInputs(previous, old) === sceneInputs(next, scene)) continue;
    for (const attempt of scene.attempts) if (attempt.state === "succeeded") attempt.state = "superseded";
  }
  if (next.scenes.length) next.state = next.scenes.every(recreationOutput) ? "complete" : "analyzed";
  await persist(next);
}
async function run(action: () => Promise<unknown>) {
  if (busy.value) return;
  working.value = true;
  pageError.value = "";
  try { await action(); } catch (error) { if (error !== "cancel" && error !== "close") pageError.value = documentError(error); }
  finally { working.value = false; }
}
async function saveNewTask(value: VideoRecreationTask, targetDirectory: string) {
  const saved = await http<{ revision: number }>({ method: "POST", url: "/api/videoRecreation/save",
    data: { directory: targetDirectory, taskId: value.id, expectedRevision: 0, snapshot: value }, signal: lifetime.signal });
  adopt(value, String(saved.revision));
  await loadMediaUrls(value, targetDirectory);
}

async function createTaskFromPath(path: string, name: string, bytes: ArrayBuffer, mime: string) {
  const targetDirectory = directory.value;
  if (!targetDirectory) throw new Error("请先选择项目");
  if (bytes.byteLength < 16 || bytes.byteLength > 100 * 1024 * 1024) throw new Error("视频文件必须大于 0 且不超过 100 MiB");
  const controller = new AbortController();
  const ffmpeg = await createBrowserFfmpeg(targetDirectory, controller.signal);
  const source = parseProbe(await probeVideo(ffmpeg, path, controller.signal), path, await digest(bytes), bytes.byteLength);
  const id = crypto.randomUUID();
  const value = emptyVideoRecreationTask(id, name.slice(0, 120) || "视频复刻", source);
  await saveNewTask(value, targetDirectory);
  if (!mime.startsWith("video/")) pageError.value = "文件 MIME 声明不是视频；FFprobe 已确认其视频流后才继续。";

}

async function ensureRecreationDirectory(files: ReturnType<typeof useWorkspaceFiles>) {
  const { entries } = await files.list();
  if (entries.some(item => item.path === "videoRecreation" && item.type === "directory")) return;
  try { await files.mkdir("videoRecreation"); }
  catch (error) {
    if (expectedEntryCode(error) !== "EEXIST") throw error;
    await files.list("videoRecreation");
  }
}

async function uploadSource(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || busy.value || !directory.value) return;
  const mime = file.type || mediaType(file.name) || "";
  if (!mime.startsWith("video/") && !mediaType(file.name)) { pageError.value = "请选择受支持的视频文件"; return; }
  if (file.size > 100 * 1024 * 1024) { pageError.value = "视频文件不能超过 100 MiB"; return; }
  loading.value = true;
  pageError.value = "";
  try {
    if (!await confirmRights()) return;
    await saveEdit();
    const id = crypto.randomUUID();
    const extension = file.name.match(/\.[a-zA-Z0-9]{1,10}$/)?.[0].toLowerCase() ?? ".mp4";
    const path = `videoRecreation/source${id.replaceAll("-", "")}${extension}`;
    const files = useWorkspaceFiles(directory.value);
    await ensureRecreationDirectory(files);
    await files.write(path, file, true);
    const bytes = await file.arrayBuffer();
    await createTaskFromPath(path, file.name.replace(/\.[^.]+$/, ""), bytes, mime);
  } catch (error) { pageError.value = documentError(error); }
  finally { loading.value = false; }
}

function imageMime(bytes: ArrayBuffer) {
  const value = new Uint8Array(bytes);
  if (value.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => value[index] === byte)) return "image/png";
  if (value.length >= 3 && value[0] === 255 && value[1] === 216 && value[2] === 255) return "image/jpeg";
  if (value.length >= 12 && String.fromCharCode(...value.slice(0, 4)) === "RIFF" && String.fromCharCode(...value.slice(8, 12)) === "WEBP") return "image/webp";
  throw new Error("参考图内容不是有效的 PNG、JPEG 或 WebP 图片");
}
async function setReference(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !task.value || busy.value || locked.value) return;
  if (!file.size || file.size > 20 * 1024 * 1024) { pageError.value = "参考图片大小须在 20 MiB 以内"; return; }
  loading.value = true;
  try {
    if (!await confirmRights()) return;
    await saveEdit();
    const bytes = await file.arrayBuffer();
    const mimeType = imageMime(bytes);
    const extension = ({ "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" } as const)[mimeType];
    const path = `videoRecreation/reference${crypto.randomUUID().replaceAll("-", "")}${extension}`;
    const files = useWorkspaceFiles(directory.value);
    await files.write(path, file, true);
    const next = clone(task.value);
    next.reference = { path, mimeType, size: bytes.byteLength, sha256: await digest(bytes) };
    task.value = next;
    await saveEdit();
  } catch (error) { pageError.value = documentError(error); }
  finally { loading.value = false; }
}
function removeReference() {
  return run(async () => {
    const next = clone(task.value!);
    delete next.reference;
    task.value = next;
    await saveEdit();
  });
}

async function browse(path = "") {
  if (!directory.value) return;
  browserPath.value = path;
  try { browserEntries.value = (await useWorkspaceFiles(directory.value).list(path)).entries.filter(item => item.type === "directory" || mediaType(item.name)); }
  catch (error) { pageError.value = documentError(error); }
}
async function useSource(path: string) {
  if (!directory.value || busy.value || !mediaType(path)) { pageError.value = "只能选择支持的视频文件"; return; }
  loading.value = true;
  pageError.value = "";
  try {
    if (!await confirmRights()) return;
    await saveEdit();
    browserVisible.value = false;
    const files = useWorkspaceFiles(directory.value);
    const bytes = await files.read(path, 100 * 1024 * 1024);
    await ensureRecreationDirectory(files);
    const name = path.split("/").at(-1)?.replace(/\.[^.]+$/, "") || "视频复刻";
    await createTaskFromPath(path, name, bytes, mediaType(path)!);
  } catch (error) { pageError.value = documentError(error); }
  finally { loading.value = false; }
}

async function confirmRights() {
  try {
    const action = await ElMessageBox.confirm("请确认你有权使用参考视频、图片、对白和音乐。此任务仅用于动画结构迁移，不用于仿冒真人肖像或声音。", "使用授权", { confirmButtonText: "确认并导入", cancelButtonText: "取消" });
    return action === "confirm";
  } catch (error) {
    if (error === "cancel" || error === "close") return false;
    throw error;
  }
}
async function openBrowser() { browserVisible.value = true; await browse(); }
async function chooseProject() { const selected = await picker.value?.chooseDirectory(); if (selected) await selectDirectory(selected); }
async function selectDirectory(path: string) {
  if (!path || path === directory.value || busy.value) return;
  switching.value = true;
  try {
    await saveEdit();
    if (accountRoot.value && normalizePath(path) === normalizePath(accountRoot.value)) throw new Error("请选择具体项目文件夹");
    const selected = await workspace.addProject(path, undefined, lifetime.signal);
    directory.value = selected.directory;
    workspace.videoRecreationDirectory = selected.directory;
    tasks.value = []; task.value = undefined; revision.value = ""; stored = ""; pageError.value = ""; analysisProgress.value = ""; releaseMedia();
    await refreshTasks();
  } catch (error) { pageError.value = documentError(error); }
  finally { switching.value = false; }
}
async function refreshTasks() {
  if (!directory.value) {
    tasks.value = [];
    task.value = undefined;
    revision.value = "";
    stored = "";
    releaseMedia();
    return;
  }
  const records = await http<{ snapshot: VideoRecreationTask; revision: number }[]>({ method: "POST", url: "/api/videoRecreation/list",
    data: { directory: directory.value }, signal: lifetime.signal });
  const loaded = records.map(item => ({ value: videoRecreationSchema.parse(item.snapshot), revision: String(item.revision) }));
  loaded.sort((a, b) => b.value.updatedAt - a.value.updatedAt);
  tasks.value = loaded.map(item => clone(item.value));
  const first = loaded[0];
  if (!first) {
    task.value = undefined;
    revision.value = "";
    stored = "";
    releaseMedia();
    return;
  }
  const restored = restoreTask(first.value);
  adopt(restored.value, first.revision);
  if (restored.changed || restored.value.scenes.some(scene => pending(scene))) {
    await reconcilePendingAttempts(restored.value);
    await persist(restored.value);
  }
  await verifySource(restored.value);
  await loadMediaUrls(restored.value);
}
async function openTask(id: string) {
  await run(async () => {
    await saveEdit();
    const records = await http<{ snapshot: VideoRecreationTask; revision: number }[]>({ method: "POST", url: "/api/videoRecreation/list",
      data: { directory: directory.value }, signal: lifetime.signal });
    const selected = records.find(item => item.snapshot.id === id);
    if (!selected) throw new Error("视频复刻任务不存在或已无权访问");
    const parsed = videoRecreationSchema.parse(selected.snapshot);
    const restored = restoreTask(parsed);
    visionSelection.value = "";
    analysisProgress.value = "";
    adopt(restored.value, String(selected.revision));
    if (restored.changed || restored.value.scenes.some(scene => pending(scene))) {
      await reconcilePendingAttempts(restored.value);
      await persist(restored.value);
    }
    await verifySource(restored.value);
    await loadMediaUrls(restored.value);
    if (restored.value.scenes.length) await loadVideoModels();
  });
}

async function verifySource(value: VideoRecreationTask) {
  const bytes = await useWorkspaceFiles(directory.value).read(value.source.path, 100 * 1024 * 1024);
  if (bytes.byteLength !== value.source.size || await digest(bytes) !== value.source.sha256) throw new Error("参考视频已发生变化，请重新导入以保护已有分析结果");
}
async function analyzeSource() {
  if (!task.value || busy.value) return;
  const next = clone(task.value);
  const nextRevision = next.analysisRevision + 1;
  next.analysisRevision = nextRevision;
  next.state = "analyzing";
  delete next.analysisError;
  next.updatedAt = Date.now();
  const controller = new AbortController();
  analysisController.value = controller;
  analyzing.value = true;
  pageError.value = "";
  analysisProgress.value = "";
  try { await persist(next); }
  catch (error) {
    analysisController.value = undefined;
    analyzing.value = false;
    pageError.value = documentError(error);
    return;
  }
  analysisProgress.value = "正在读取视频流";
  const output = `videoRecreation/frames${next.id.replaceAll("-", "")}Attempt${nextRevision}`;
  try {
    controller.signal.throwIfAborted();
    await verifySource(next);
    const ffmpeg = await createBrowserFfmpeg(directory.value, controller.signal);
    await useWorkspaceFiles(directory.value).mkdir(output);
    controller.signal.throwIfAborted();
    const result = await analyzeVideo({
      ffmpeg,
      workspace: useWorkspaceFiles(directory.value),
      source: next.source.path,
      directory: output,
      method: "content",
      threshold: 27,
      minSceneSeconds: Math.max(0.12, 2 / (next.source.frameRate ?? 25)),
      maxDuration: 180,
      maxPixels: 3840 * 2160, maxFrameRate: 60,
      frames: true,
      clips: false,
      audio: false,
      signal: controller.signal,
      onProgress(percent, label) { analysisProgress.value = `${label} · ${Math.round(percent)}%`; },
    });
    const analyzed = clone(task.value!);
    analyzed.source.duration = result.duration;
    analyzed.source.width = result.width;
    analyzed.source.height = result.height;
    analyzed.source.frameRate = result.frameRate;
    analyzed.source.streamIndex = result.sourceVideoStreamIndex;
    analyzed.source.offset = result.sourceVideoOffset;
    analyzed.scenes = [];
    for (const scene of result.scenes) {
      controller.signal.throwIfAborted();
      if (!scene.image) throw new Error(`镜头 ${scene.index} 没有提取到关键帧`);
      const keyframe = await fingerprintFile(scene.image, "image/jpeg", 20 * 1024 * 1024);
      analyzed.scenes.push({
        id: crypto.randomUUID(), index: scene.index, sourceStart: scene.start, sourceEnd: scene.end,
        targetDuration: Math.max(5, Math.round(scene.end - scene.start)), keyframePath: keyframe.path,
        keyframeSize: keyframe.size, keyframeSha256: keyframe.sha256,
        description: "", dialogue: "", camera: "", prompt: "", attempts: [],
      });
    }
    analyzed.state = "analyzed";
    analyzed.updatedAt = Date.now();
    controller.signal.throwIfAborted();
    await persist(analyzed);
    analysisProgress.value = "拆解完成";
    await loadMediaUrls(analyzed);
  } catch (error) {
    if (task.value?.state === "analyzed") { pageError.value = documentError(error); return; }
    analysisProgress.value = "";
    const interrupted = clone(task.value!);
    interrupted.state = controller.signal.aborted ? "cancelled" : "failed";
    interrupted.analysisError = controller.signal.aborted ? "拆解已取消；源视频与已完成的派生文件均已保留" : (documentError(error) + "（拆解目录：" + output + "）").slice(0, 4000);
    interrupted.updatedAt = Date.now();
    if (!controller.signal.aborted) pageError.value = documentError(error);
    if ((error as { status?: number } | null)?.status !== 409) {
      try { await persist(interrupted); } catch (saveError) { pageError.value = documentError(saveError); }
    }
  } finally {
    analysisController.value = undefined;
    analyzing.value = false;
  }
}

async function extractFrame(value: VideoRecreationTask, scene: VideoRecreationScene) {
  const at = (scene.sourceStart + scene.sourceEnd) / 2;
  const out = "videoRecreation/frame" + crypto.randomUUID().replaceAll("-", "") + ".jpg";
  const ffmpeg = await createBrowserFfmpeg(directory.value, lifetime.signal);
  const cmd = ffmpeg(value.source.path).seekInput(Math.max(0, (value.source.offset ?? 0) + at - 0.000001)).noAudio()
    .outputOptions("-map", "0:" + value.source.streamIndex, "-q:v", "2").frames(1).output(out);
  await runFfmpeg(cmd, lifetime.signal);
  if (!(await probeVideo(ffmpeg, out, lifetime.signal)).streams.some(s => s.width && s.height)) throw new Error("关键帧提取失败：" + out);
  const keyframe = await fingerprintFile(out, "image/jpeg", 20 * 1024 * 1024);
  scene.keyframePath = keyframe.path;
  scene.keyframeSize = keyframe.size;
  scene.keyframeSha256 = keyframe.sha256;
  delete scene.vision;
  delete scene.visionAttempt;
}
async function editScenes(action: (t: VideoRecreationTask) => Promise<void> | void) {
  if (locked.value) return;
  await run(async () => {
    await saveEdit();
    const value = clone(task.value!);
    await verifySource(value);
    await action(value);
    value.scenes.forEach((s, i) => { s.index = i + 1; });
    videoRecreationSchema.parse(value);
    task.value = value;
    await saveEdit();
    await loadMediaUrls(value);
  });
}
function refreshKeyframe(i: number) { return editScenes(t => extractFrame(t, t.scenes[i]!)); }
function editBoundary(i: number, edge: "start" | "end", event: Event) {
  const field = event.target as HTMLInputElement;
  const n = field.valueAsNumber;
  field.value = String(edge === "start" ? task.value!.scenes[i]!.sourceStart : task.value!.scenes[i]!.sourceEnd);
  return editScenes(async t => {
    const scene = t.scenes[i]!;
    const previous = edge === "start" ? t.scenes.find(s => s.sourceEnd === scene.sourceStart) : scene;
    const next = edge === "end" ? t.scenes.find(s => s.sourceStart === scene.sourceEnd) : scene;
    const fps = t.source.frameRate!;
    const at = Math.round(n * fps) / fps;
    if (!previous || !next || !Number.isFinite(at) || at <= previous.sourceStart || at >= next.sourceEnd) throw new Error("切点需位于相邻源镜头之间，不能移动片头或片尾");
    previous.sourceEnd = next.sourceStart = at;
    await extractFrame(t, previous); await extractFrame(t, next);
  });
}
function splitScene(i: number) {
  return editScenes(async t => {
    const left = t.scenes[i]!;
    const fps = t.source.frameRate!;
    const middle = Math.round((left.sourceStart + left.sourceEnd) * fps / 2) / fps;
    if (middle <= left.sourceStart || middle >= left.sourceEnd) throw new Error("无法继续拆分此镜头");
    const right = { ...left, id: crypto.randomUUID(), sourceStart: middle, attempts: [] };
    left.sourceEnd = middle;
    await extractFrame(t, left); await extractFrame(t, right);
    t.scenes.splice(i + 1, 0, right);
  });
}
function mergeScene(i: number) {
  return editScenes(async t => {
    const scene = t.scenes[i]!;
    const next = t.scenes.find(s => s.sourceStart === scene.sourceEnd);
    if (!next) throw new Error("这是最后一个源镜头");
    await ElMessageBox.confirm("合并后保留前一镜头的策划与两段的生成历史，旧输出文件不会删除。", "合并镜头");
    scene.sourceEnd = next.sourceEnd;
    scene.attempts.push(...next.attempts.map(a => ({ ...a, state: a.state === "succeeded" ? "superseded" as const : a.state })));
    await extractFrame(t, scene);
    t.scenes.splice(t.scenes.indexOf(next), 1);
  });
}
function moveScene(i: number, delta: number) { return editScenes(t => { t.scenes.splice(i + delta, 0, ...t.scenes.splice(i, 1)); }); }

async function loadVideoModels() {
  if (!directory.value || !task.value?.scenes.length) return;
  try {
    const [media, language] = await Promise.all([ai.getMediaModels(lifetime.signal), ai.getModels(lifetime.signal, true)]);
    mediaModels.value = media.filter(model => model.type === "video" && model.mode?.some(mode => isSupportedMode(mode)
      && (typeof mode !== "object" || imageLimit(mode) > 0))
      && model.durationResolutionMap?.some(item => item.duration.some(value => Number.isInteger(value) && value >= 5 && value <= 600)));
    visionModels.value = language.filter(model => model.supportsImageInput === true);
    if (visionSelection.value && !findNodeModel(visionModels.value, visionSelection.value)) visionSelection.value = "";
  } catch (error) { pageError.value = documentError(error); }
}

function selectModel(event: Event) {
  const selection = (event.target as HTMLSelectElement).value;
  void run(async () => {
    const model = selection ? findNodeModel(mediaModels.value, selection) : undefined;
    const next = clone(task.value!);
    if (!model) {
      delete next.model;
      delete next.mode;
      next.resolution = "";
      next.generateAudio = false;
    } else {
      next.model = getNodeModelIdentity(model);
      const modes = model.mode?.filter(isSupportedMode) ?? [];
      next.mode = modes.find(item => item === "singleImage") ?? modes.find(item => item === "text") ?? modes[0];
      const supportedDurations = [...new Set(model.durationResolutionMap?.flatMap(item => item.duration) ?? [])].filter(value => Number.isInteger(value) && value >= 5 && value <= 600).sort((a, b) => a - b);
      for (const scene of next.scenes) if (!supportedDurations.includes(scene.targetDuration)) scene.targetDuration = supportedDurations[0]!;
      const commonResolutions = model.durationResolutionMap?.filter(item => next.scenes.every(scene => item.duration.includes(scene.targetDuration))).flatMap(item => item.resolution) ?? [];
      next.resolution = [...new Set(commonResolutions)].sort((a, b) => (Number.parseFloat(a) || Infinity) - (Number.parseFloat(b) || Infinity))[0] ?? "";
      next.generateAudio = model.audio === true || model.audio === "optional";
    }
    task.value = next;
    await saveEdit();
  });
}

function selectMode(event: Event) {
  void run(async () => {
    const value = JSON.parse((event.target as HTMLSelectElement).value) as unknown;
    if (!isSupportedMode(value)) throw new Error("所选生成模式不再受当前型号支持");
    task.value!.mode = value;
    await saveEdit();
  });
}

function imageLimit(mode: VideoRecreationMode) {
  if (mode === "text") return 0;
  if (Array.isArray(mode)) return Number(mode.find(item => item.startsWith("imageReference:"))?.split(":")[1] ?? 0);
  return mode === "singleImage" ? 1 : 2;
}
function buildVideoRequest(value: VideoRecreationTask, scene: VideoRecreationScene, model: VideoRequestModel): NodeVideoRequest {
  const mode = value.mode;
  if (!mode || !isSupportedMode(mode)) throw new Error("请选择当前型号支持的生成模式");
  if (!durationsFor(model).includes(scene.targetDuration)) throw new Error("镜头目标时长不受所选型号支持");
  const { providerId, modelId } = getNodeModelIdentity(model);
  const prompt = `${recreationPrompt(value, scene)}\n\n仅重新创作新主题下的内容；只借鉴镜头结构，不复制参考画面中的人物、品牌标识、字幕或具体台词。`;
  const request: NodeVideoRequest = {
    providerId, modelId, prompt, directory: directory.value,
    outputDirectory: `videoRecreation/generated/${crypto.randomUUID().replaceAll("-", "")}`,
    mode, duration: scene.targetDuration, ratio: value.ratio,
    resolution: value.resolution || undefined,
    generateAudio: model.audio === "optional" ? value.generateAudio : model.audio,
  };
  if (mode === "text") return request;
  const keyframe = { path: scene.keyframePath, mimeType: "image/jpeg" };
  const roleImage = value.reference ? { path: value.reference.path, mimeType: value.reference.mimeType } : undefined;
  if (mode === "singleImage") {
    request.images = [roleImage ?? keyframe];
    request.referenceOrder = [{ type: "image", index: 0 }];
  } else if (Array.isArray(mode)) {
    const limit = imageLimit(mode);
    const images = limit === 1 && roleImage ? [roleImage] : [keyframe, roleImage].filter((item): item is NonNullable<typeof item> => !!item).slice(0, limit);
    if (!images.length) throw new Error("当前型号要求至少一张图片参考");
    request.images = images;
    request.referenceOrder = images.map((_image, index) => ({ type: "image", index }));
  } else if (mode === "endFrameOptional") {
    if (roleImage) request.images = [roleImage];
    request.lastFrame = keyframe;
    request.referenceOrder = [...(roleImage ? [{ type: "image" as const, index: 0 }] : []), { type: "lastFrame" }];
  } else {
    if (roleImage) request.images = [roleImage];
    request.firstFrame = keyframe;
    request.referenceOrder = [...(roleImage ? [{ type: "image" as const, index: 0 }] : []), { type: "firstFrame" }];
  }
  return request;
}
function durationsFor(model: Pick<NodeMediaModel, "durationResolutionMap">) {
  return [...new Set(model.durationResolutionMap?.flatMap(item => item.duration) ?? [])].filter(value => Number.isInteger(value) && value >= 5 && value <= 600);
}
async function updateAttempt(sceneId: string, taskId: string, state: VideoRecreationScene["attempts"][number]["state"], errorText = "") {
  if (!task.value) return;
  const next = clone(task.value);
  const scene = next.scenes.find(item => item.id === sceneId);
  const attempt = scene?.attempts.find(item => item.taskId === taskId);
  if (!scene || !attempt || ["succeeded", "failed", "cancelled", "superseded"].includes(attempt.state)) return;
  if (attempt.state === state && attempt.error === errorText) return;
  attempt.state = state;
  attempt.error = errorText.slice(0, 4000);
  next.state = next.scenes.every(recreationOutput) ? "complete" : state === "interrupted" ? "interrupted" : state === "failed" || state === "cancelled" ? "analyzed" : "generating";
  await persist(next);
}
function statusUpdater(sceneId: string, taskId: string) {
  return async (status: NodeMediaTaskStatus) => {
    const errorText = status.result && status.result.code !== 200 ? status.result.message : "";
    const state = status.state === "failed" ? "failed" : status.state === "cancelled" ? "cancelled"
      : status.state === "interrupted" ? "interrupted" : status.state === "running" ? "running" : "running";
    await updateAttempt(sceneId, taskId, state, errorText);
  };
}
function describeScene(scene: VideoRecreationScene) {
  visioning.value = true;
  return run(async () => {
    const model = visionModel.value;
    const value = task.value;
    if (!model || model.supportsImageInput !== true || !value) throw new Error("请选择明确支持图片输入的画面理解型号");
    const current = value.scenes.find(item => item.id === scene.id);
    if (!current) throw new Error("镜头已不存在，请刷新任务");
    if (["submitting", "running"].includes(current.visionAttempt?.state ?? "")) throw new Error("原画面分析仍在处理或待核对；不会重复提交");
    await saveEdit();
    await verifySource(value);
    await verifyFile({ path: current.keyframePath, size: current.keyframeSize, sha256: current.keyframeSha256 }, "镜头关键帧", 20 * 1024 * 1024);
    const identity = getNodeModelIdentity(model);
    const requestHash = await digest(new TextEncoder().encode(JSON.stringify({ model: identity, frameSha256: current.keyframeSha256 })).buffer);
    const price = model.priceLabel || "模型目录未提供精确价格；该调用按平台当前 AI 费率与钱包预占规则执行。";
    await ElMessageBox.confirm(
      `将仅发送镜头 ${current.index} 的关键帧（${formatBytes(current.keyframeSize)}）给 ${model.providerLabel} / ${model.label}。源视频、音轨、字幕和其他镜头不会发送。${price}`,
      "确认画面分析", { confirmButtonText: "发送关键帧并分析", cancelButtonText: "取消", distinguishCancelAndClose: true },
    );
    const attemptId = crypto.randomUUID();
    const next = clone(task.value!);
    const target = next.scenes.find(item => item.id === current.id)!;
    target.visionAttempt = { taskId: attemptId, state: "submitting", model: identity, frameSha256: current.keyframeSha256, requestHash, startedAt: Date.now(), error: "" };
    task.value = next;
    await persist(next);
    try {
      const result = await http<{ suggestion: string; snapshot: VideoRecreationTask; revision: number }>({
        method: "POST", url: "/api/videoRecreation/analyze", timeout: 10 * 60 * 1000,
        data: { directory: directory.value, taskId: next.id, sceneId: current.id, attemptId, model: identity }, signal: lifetime.signal,
      });
      adopt(videoRecreationSchema.parse(result.snapshot), String(result.revision));
      ElMessage.success("画面分析建议已保存，请检查后再采用");
    } catch (error) {
      const records = await http<{ snapshot: VideoRecreationTask; revision: number }[]>({ method: "POST", url: "/api/videoRecreation/list",
        data: { directory: directory.value }, signal: lifetime.signal }).catch(() => []);
      const saved = records.find(item => item.snapshot.id === next.id);
      if (saved) adopt(videoRecreationSchema.parse(saved.snapshot), String(saved.revision));
      throw error;
    }
  }).finally(() => { visioning.value = false; });
}
function applyVisionSuggestion(scene: VideoRecreationScene) {
  return run(async () => {
    await saveEdit();
    const current = task.value?.scenes.find(item => item.id === scene.id);
    const attempt = current?.visionAttempt;
    if (!current || attempt?.state !== "succeeded" || !attempt.suggestion || attempt.frameSha256 !== current.keyframeSha256) {
      throw new Error("该分析建议已过期或不可用，请重新分析当前关键帧");
    }
    await ElMessageBox.confirm(attempt.suggestion, "检查画面描述建议", { confirmButtonText: "采用并保存", cancelButtonText: "保留现有描述", distinguishCancelAndClose: true });
    const next = clone(task.value!);
    const target = next.scenes.find(item => item.id === scene.id)!;
    target.description = attempt.suggestion!;
    target.vision = { model: attempt.model, frameSha256: attempt.frameSha256, analyzedAt: Date.now() };
    task.value = next;
    await saveEdit();
  });
}
function submitScene(scene: VideoRecreationScene) {
  return run(() => submitSceneTask(scene.id));
}
async function submitSceneTask(sceneId: string) {
  if (!task.value || !chosenModel.value) throw new Error("请先选择视频生成型号");
  const currentScene = task.value.scenes.find(item => item.id === sceneId);
  if (!currentScene || pending(currentScene)) throw new Error("请先核对或取消该镜头的原媒体任务，不会重复提交");
  await saveEdit();
  const value = clone(task.value!);
  const scene = value.scenes.find(item => item.id === sceneId);
  const model = findNodeModel(mediaModels.value, value.model!);
  if (!scene || !model || !value.theme.trim()) throw new Error("请填写新主题并检查生成型号");
  if (scene.attempts.length >= 20) throw new Error("此镜头已达到 20 次生成记录上限，请新建复刻任务保留完整历史");
  await verifySource(value);
  await verifyFile({ path: scene.keyframePath, size: scene.keyframeSize, sha256: scene.keyframeSha256 }, "镜头关键帧", 20 * 1024 * 1024);
  if (value.reference) await verifyFile(value.reference, "角色／产品参考图", 20 * 1024 * 1024);
  const request = buildVideoRequest(value, scene, model);
  const price = await ai.getMediaPrice({ ...request, mediaType: "video" }, lifetime.signal);
  const referenceNames = [
    ...(request.images ?? []).map(image => image.path === scene.keyframePath ? "当前镜头关键帧" : "用户选择的角色／产品参考图"),
    ...(request.firstFrame ? ["当前镜头关键帧（首帧）"] : []),
    ...(request.lastFrame ? ["当前镜头关键帧（尾帧）"] : []),
  ].join("、") || "不发送图像";
  await ElMessageBox.confirm(
    `仅生成镜头 ${scene.index} 的 1 个版本。型号：${model.providerLabel} / ${model.label}；时长：${scene.targetDuration} 秒；画幅：${value.ratio}；清晰度：${value.resolution || "模型默认"}；声音：${request.generateAudio === undefined ? "模型默认（未指定）" : request.generateAudio ? "生成" : "不生成"}；发送素材：${referenceNames || "无"}。${price ? `费用：${price.price}。${price.tips}` : "费用未知；按平台现行模型网关与钱包预占策略执行。"}`,
    "确认本次生成与费用", { confirmButtonText: "确认并生成 1 个镜头", cancelButtonText: "取消", distinguishCancelAndClose: true },
  );
  const taskId = crypto.randomUUID();
  const bytes = new TextEncoder().encode(JSON.stringify(request));
  const requestHash = await digest(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  scene.attempts.push({ taskId, state: "submitting", requestHash, error: "" });
  value.state = "generating";
  await persist(value);
  let resultReceived = false;
  try {
    const results = await ai.generateVideo(request, lifetime.signal, { taskId, onStatus: statusUpdater(scene.id, taskId) });
    resultReceived = true;
    if (results.length !== 1 || results[0]?.mediaType !== "video" || !results[0].mimeType.startsWith("video/")) throw new Error("本次模型任务未返回唯一有效的视频结果；原始任务记录已保留");
    const output = await fingerprintFile(results[0].path, results[0].mimeType);
    const latest = clone(task.value!);
    const target = latest.scenes.find(item => item.id === scene.id)!;
    for (const old of target.attempts) if (old.state === "succeeded") old.state = "superseded";
    const attempt = target.attempts.find(item => item.taskId === taskId)!;
    attempt.state = "succeeded";
    attempt.error = "";
    attempt.output = output;
    latest.state = latest.scenes.every(recreationOutput) ? "complete" : "analyzed";
    await persist(latest);
    ElMessage.success(`镜头 ${scene.index} 生成完成`);
  } catch (error) {
    const current = task.value?.scenes.find(item => item.id === scene.id)?.attempts.find(item => item.taskId === taskId);
    if (current && !["failed", "cancelled", "superseded"].includes(current.state)) {
      const rejected = (error as { mediaTaskRejected?: boolean }).mediaTaskRejected === true;
      await updateAttempt(scene.id, taskId, rejected || resultReceived ? "failed" : "interrupted", documentError(error));
    }
    throw error;
  }
}
function canCancel(scene: VideoRecreationScene) {
  const attempt = pending(scene);
  return !!attempt && attempt.state !== "cancelling" && !cancellingIds.value.includes(attempt.taskId);
}
const cancellingIds = ref<string[]>([]);
async function cancelScene(scene: VideoRecreationScene) {
  const attempt = pending(scene);
  if (!attempt || !canCancel(scene) || !directory.value) return;
  cancellingIds.value = [...cancellingIds.value, attempt.taskId];
  try {
    await updateAttempt(scene.id, attempt.taskId, "cancelling");
    await ai.cancelMedia(directory.value, attempt.taskId);
    const items = await http<NodeMediaTaskStatus[]>({ method: "POST", url: "/api/ai/media/tasks/status", data: { directory: directory.value, taskIds: [attempt.taskId] } });
    const current = items.find(item => item.taskId === attempt.taskId);
    if (!current) throw new Error("取消后未能核对原任务状态");
    await statusUpdater(scene.id, attempt.taskId)(current);
  } catch (error) {
    const current = task.value?.scenes.find(item => item.id === scene.id)?.attempts.find(item => item.taskId === attempt.taskId);
    if (current && current.state === "cancelling") await updateAttempt(scene.id, attempt.taskId, "interrupted", `取消结果未知：${documentError(error)}`);
    pageError.value = documentError(error);
  } finally { cancellingIds.value = cancellingIds.value.filter(id => id !== attempt.taskId); }
}
function recover(scene: VideoRecreationScene) {
  return run(async () => {
    const attempt = pending(scene);
    if (!attempt || !directory.value) return;
    try {
      const results = await ai.resumeMedia(directory.value, attempt.taskId, lifetime.signal, { onStatus: statusUpdater(scene.id, attempt.taskId) });
      if (results.length !== 1 || results[0]?.mediaType !== "video" || !results[0].mimeType.startsWith("video/")) throw new Error("原任务没有返回唯一有效的视频结果");
      const output = await fingerprintFile(results[0].path, results[0].mimeType);
      const next = clone(task.value!);
      const target = next.scenes.find(item => item.id === scene.id)!;
      for (const old of target.attempts) if (old.state === "succeeded") old.state = "superseded";
      const completed = target.attempts.find(item => item.taskId === attempt.taskId)!;
      completed.state = "succeeded";
      completed.error = "";
      completed.output = output;
      next.state = next.scenes.every(recreationOutput) ? "complete" : "analyzed";
      await persist(next);
    } catch (error) {
      const current = task.value?.scenes.find(item => item.id === scene.id)?.attempts.find(item => item.taskId === attempt.taskId);
      if (current && !["failed", "cancelled", "superseded"].includes(current.state)) await updateAttempt(scene.id, attempt.taskId, "interrupted", documentError(error));
      throw error;
    }
  });
}
function transfer() {
  return run(async () => {
    if (!task.value || task.value.handedOff || !directory.value) throw new Error("当前任务不能转入制作台");
    await saveEdit();
    const value = clone(task.value!);
    if (!value.scenes.length || value.scenes.some(scene => pending(scene) || !recreationOutput(scene))) throw new Error("请先完成每个镜头的生成，并核对未完成任务");
    for (const scene of value.scenes) {
      await verifyFile({ path: scene.keyframePath, size: scene.keyframeSize, sha256: scene.keyframeSha256 }, `镜头 ${scene.index} 关键帧`, 20 * 1024 * 1024);
      await verifyFile(recreationOutput(scene)!, `镜头 ${scene.index} 生成结果`);
    }
    await ElMessageBox.confirm("将把分镜、生成结果和可编辑画布合并到当前项目的 production.json。已有文件不覆盖；版本冲突会保留原制作记录。", "确认转入制作台", { confirmButtonText: "写入制作台", cancelButtonText: "取消", distinguishCancelAndClose: true });
    value.state = "handoff";
    await persist(value);
    transferring.value = true;
    try {
      await handoffRecreation(directory.value, task.value!);
      const completed = clone(task.value!);
      completed.handedOff = true;
      completed.state = "complete";
      await persist(completed);
    } finally { transferring.value = false; }
    await openProduction();
  });
}
async function openProduction() {
  if (!task.value || !directory.value) return;
  openingProduction = true;
  try {
    await workspace.openProject(directory.value, directory.value, lifetime.signal);
    if (await router.push({ path: "/workspace", query: { episodeId: task.value.id } })) throw new Error("制作台未能打开，请稍后重试");
  } finally { openingProduction = false; }
}

watch(directory, (path, previous) => {
  if (path === previous) return;
  pageError.value = "";
  mediaModels.value = [];
  visionModels.value = [];
  visionSelection.value = "";
});
watch(() => task.value?.scenes.length ?? 0, count => { if (count) void loadVideoModels(); });
async function beforeNavigate() {
  if (openingProduction) return true;
  const hasRecoverableMediaTask = task.value?.scenes.some(scene => pending(scene)) ?? false;
  if (loading.value || analyzing.value || extracting.value || switching.value || visioning.value || transferring.value
    || working.value && !hasRecoverableMediaTask) {
    ElMessage.warning("当前素材处理或交接尚未完成，请等待后再切换页面");
    return false;
  }
  try { await saveEdit(); return true; }
  catch (error) { ElMessage.error(documentError(error)); return false; }
}
onBeforeRouteUpdate(beforeNavigate);
onBeforeRouteLeave(beforeNavigate);
onMounted(async () => {
  if (publicWeb.value && currentUser.value?.role === "user") {
    try { accountRoot.value = (await http<{ absolutePath: string }>({ method: "GET", url: "/api/workspaces/list", signal: lifetime.signal })).absolutePath; }
    catch (error) { pageError.value = documentError(error); return; }
  }
  const selected = [workspace.videoRecreationDirectory, workspace.project?.directory, projects.value[0]?.directory]
    .find(path => path && (!accountRoot.value || normalizePath(path) !== normalizePath(accountRoot.value)));
  if (selected) await selectDirectory(selected);
  else await refreshTasks();
  await browse();
  if (task.value?.scenes.length) await loadVideoModels();
});
onScopeDispose(() => { lifetime.abort(); analysisController.value?.abort(); releaseMedia(); });
</script>

<style scoped lang="scss">
.videoRecreationPage {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--el-text-color-primary);
  background: var(--el-bg-color);

  // ACT: 粒子背景保持绝对定位铺底，其余子元素才提升层级，避免背景占位挤走内容。
  > *:not(.particleBackdrop) { position: relative; }

  .topbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px 14px;
    padding: 14px 20px;
    border-bottom: 1px solid var(--el-border-color-light);

    h1 { margin: 0 8px 0 0; font-size: 20px; font-weight: 600; background: linear-gradient(100deg, var(--el-text-color-primary) 35%, var(--el-color-primary) 50%, var(--el-text-color-primary) 65%); background-size: 220% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: flShine 5s linear infinite; } @media (prefers-reduced-motion: reduce) { h1 { animation: none; background: none; color: inherit; } }
    .projectSelect { display: flex; align-items: center; gap: 8px; }
    .projectSelect :deep(.el-select) { width: min(300px, 32vw); min-width: 180px; }
    .uploadButton {
      display: inline-flex;
      align-items: center;
      min-height: 32px;
      padding: 0 12px;
      border: 1px solid var(--el-border-color);
      border-radius: 6px;
      color: var(--el-text-color-regular);
      cursor: pointer;

      input { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      &:focus-within { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
      &.disabled { cursor: not-allowed; opacity: 0.55; }
    }
  }

  > :deep(.el-alert) { margin: 10px 18px 0; width: auto; }

  .workspace {
    display: grid;
    flex: 1;
    grid-template-columns: minmax(190px, 240px) minmax(0, 1fr);
    min-height: 0;
    overflow: hidden;
  }

  .taskList {
    min-height: 0;
    padding: 16px 10px;
    overflow: auto;
    border-right: 1px solid var(--el-border-color-light);

    h2 { margin: 0 8px 10px; font-size: 14px; font-weight: 600; }
    :deep(.el-empty) { padding: 14px 0; }
    .taskItem {
      display: grid;
      width: 100%;
      gap: 5px;
      padding: 10px 9px;
      border: 0;
      border-radius: 5px;
      color: inherit;
      background: transparent;
      text-align: left;
      cursor: pointer;
      overflow-wrap: anywhere;

      border: 1px solid transparent;
      border-radius: var(--ui-radius);
      transition: background var(--fl-duration) var(--fl-ease), border-color var(--fl-duration) var(--fl-ease);

      &:hover {
        border-color: var(--fl-glass-edge);
        background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass);
      }
      &:focus-visible { outline: 2px solid var(--el-color-primary); }
      &.selected {
        border-color: var(--el-color-primary);
        background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass-hi);
        box-shadow: inset 0 1px 0 var(--fl-glass-inset);
      }
      .taskMeta { color: var(--el-text-color-secondary); font-size: 12px; }
    }
  }

  .taskPanel {
    container-type: inline-size;
    min-width: 0;
    min-height: 0;
    padding: 18px 22px 28px;
    overflow: auto;

    .taskHeader {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 14px;

      h2 { margin: 0 0 5px; font-size: 20px; font-weight: 600; overflow-wrap: anywhere; }
      p { margin: 0; color: var(--el-text-color-secondary); font-size: 13px; overflow-wrap: anywhere; }
    }

    :deep(.el-steps) { margin: 10px 0 20px; }
    .sourceSection, .planSection { min-width: 0; padding: 18px 0; border-top: 1px solid var(--el-border-color-light); }
    .sectionHeading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 6px 14px; margin-bottom: 12px;
      h3 { margin: 0; font-size: 16px; font-weight: 600; }
      span { color: var(--el-text-color-secondary); font-size: 12px; }
    }
    .sourcePreview { display: block; width: min(100%, 620px); max-height: 360px; margin: 10px 0; background: #17191c; object-fit: contain; border-radius: var(--ui-radius-large); box-shadow: 0 0 0 1px var(--fl-glass-edge), 0 0 28px -6px color-mix(in srgb, var(--el-color-primary) 38%, transparent); }
    .sourceSection > p { color: var(--el-text-color-secondary); font-size: 13px; }
    .errorText { color: var(--el-color-danger); overflow-wrap: anywhere; }
    .globalFields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; max-width: 1000px; }
    .planSection > fieldset { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 12px; margin: 0; padding: 0; border: 0; overflow-wrap: anywhere;
      > label { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; }
      > label input, > label select { max-width: 100%; }
      > label input:not([type="file"]), > label select { min-height: 32px; padding: 4px 8px; border: 1px solid var(--el-border-color); border-radius: 5px; color: inherit; background: var(--el-bg-color); }
    }
    .fieldNotice { max-width: 800px; margin: 0; color: var(--el-color-warning-dark-2); font-size: 12px; }
    .sceneList { display: grid; gap: 14px; margin: 18px 0; }
    .sceneRow {
      display: grid;
      grid-template-columns: minmax(230px, 0.85fr) minmax(280px, 1.4fr);
      gap: 14px;
      padding: 14px;
      margin-bottom: 12px;
      border: 1px solid var(--fl-glass-edge);
      border-radius: var(--ui-radius-large);
      background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass);
      box-shadow: inset 0 1px 0 var(--fl-glass-inset);
    }
    .sceneVisual { display: grid; grid-template-columns: minmax(120px, 0.9fr) minmax(120px, 1fr); align-content: start; gap: 12px;
      img { width: 100%; max-height: 220px; aspect-ratio: 16 / 9; border-radius: 4px; background: var(--el-fill-color-light); object-fit: contain; }
      > div { display: grid; align-content: start; gap: 7px; min-width: 0; }
      strong { font-size: 14px; }
      span { color: var(--el-text-color-secondary); font-size: 12px; }
      label { display: grid; gap: 3px; color: var(--el-text-color-secondary); font-size: 12px; }
      input { width: 100%; min-width: 0; min-height: 30px; padding: 3px 6px; border: 1px solid var(--el-border-color); border-radius: 4px; color: inherit; background: var(--el-bg-color); }
    }
    .sceneFields { display: grid; align-content: start; gap: 8px; min-width: 0; margin: 0; padding: 0; border: 0;
      > label { display: flex; align-items: center; gap: 8px; font-size: 13px; }
      select { min-height: 30px; padding: 3px 8px; border: 1px solid var(--el-border-color); border-radius: 4px; color: inherit; background: var(--el-bg-color); }
    }
    .sceneActions, .sceneGeneration { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .sceneGeneration { grid-column: 1 / -1; padding-left: 4px; }
    .sceneGeneration details { flex-basis: 100%; overflow-wrap: anywhere;
      summary { color: var(--el-text-color-secondary); cursor: pointer; }
      p { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; margin: 6px 0; font-size: 12px; }
    }
  }

  .emptyPanel { align-self: center; justify-self: center; grid-column: 2; }

  @media (max-width: 760px) {
    .topbar { padding: 12px 14px;
      .projectSelect { flex: 1 1 100%; }
      .projectSelect :deep(.el-select) { width: min(100%, 360px); }
    }
    .workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); overflow: auto; }
    .taskList { max-height: 170px; border-right: 0; border-bottom: 1px solid var(--el-border-color-light); }
    .taskPanel { padding: 14px; overflow: visible; }
    .emptyPanel { grid-column: 1; }
  }

  @container (max-width: 654px) {
    .taskPanel .sceneRow { grid-template-columns: minmax(0, 1fr); }
    .taskPanel .sceneGeneration { grid-column: 1; padding-left: 0; }
  }

  @media (max-width: 440px) {
    .topbar { gap: 8px; }
    .topbar h1 { flex-basis: 100%; }
  }

  @container (max-width: 360px) {
    .taskPanel .globalFields { grid-template-columns: minmax(0, 1fr); }
    .taskPanel .sceneVisual { grid-template-columns: minmax(0, 1fr); }
    .taskPanel .sceneVisual img { max-height: 260px; }
  }
}
</style>
