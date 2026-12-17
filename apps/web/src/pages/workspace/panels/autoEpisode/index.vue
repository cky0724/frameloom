<template>
  <section class="autoEpisodePanel" aria-label="自动生集">
    <particleBackdrop />
    <header class="autoHeader"><div><h1>自动生集</h1><p>提供单集剧本，自动拆分镜、生成角色场景与镜头视频，最后合成整集粗剪。</p></div><el-button :disabled="busy || saving" @click="perform(newEpisode)">新建自动生集</el-button></header>
    <div class="autoLayout">
      <aside class="runSidebar" aria-label="自动生集记录"><div class="sidebarHeader"><strong>生成记录</strong><el-button text :disabled="busy || actionBusy" :loading="loading" @click="perform(refresh)">刷新</el-button></div><p v-if="historyError" class="errorState" role="alert">{{ historyError }}</p><button v-for="item in history" :key="item.id" type="button" class="runItem" :class="{ selected: current?.id === item.id }" :disabled="busy || actionBusy" @click="perform(() => openRun(item.id))"><strong>{{ item.name }}</strong><span>{{ stateLabels[current && current.id === item.id ? current.state : item.state] }} · {{ new Date(item.createdAt).toLocaleDateString() }}</span></button></aside>
      <div class="autoContent">
        <p v-if="error || actionError" class="errorState" role="alert">{{ error || actionError }}</p>
        <div v-if="dirty && !busy" class="draftActions"><span>当前记录有未保存内容。</span><el-button @click="perform(flushSave)">重试保存</el-button><el-button @click="perform(downloadDraft)">下载记录草稿</el-button></div>
        <template v-if="!current">
          <el-form class="autoForm" labelPosition="top" :disabled="actionBusy || busy">
            <el-form-item label="本集名称"><el-input v-model="form.name" :maxlength="120" /></el-form-item>
            <el-form-item label="单集剧本"><el-input v-model="form.script" type="textarea" :autosize="{ minRows: 10, maxRows: 22 }" :maxlength="30000" :showWordLimit="true" /></el-form-item>
            <el-form-item label="画面风格"><el-input v-model="form.style" :maxlength="2000" /></el-form-item>
            <div class="formGrid">
              <el-form-item label="自动分镜数量"><el-input-number v-model="form.shotCount" :min="1" :precision="0" /></el-form-item>
              <el-form-item label="成片比例"><el-select v-model="form.ratio"><el-option v-for="ratio in ratios" :key="ratio" :label="ratio" :value="ratio" /></el-select></el-form-item>
              <el-form-item label="文本模型"><el-select v-model="form.textModel" filterable @visibleChange="refreshOpenModels"><el-option v-for="model in textModels" :key="getNodeModelKey(model)" :label="model.label" :value="getNodeModelKey(model)" /></el-select></el-form-item>
              <el-form-item label="图片模型"><el-select v-model="form.imageModel" filterable @visibleChange="refreshOpenModels"><el-option v-for="model in imageModels" :key="getNodeModelKey(model)" :label="model.label" :value="getNodeModelKey(model)" /></el-select></el-form-item>
              <el-form-item label="图片尺寸"><el-select v-model="form.imageSize"><el-option v-for="size in imageSizes" :key="size" :label="size" :value="size" /></el-select></el-form-item>
              <el-form-item label="图生视频模型"><el-select v-model="form.videoModel" filterable @visibleChange="refreshOpenModels"><el-option v-for="model in videoModels" :key="getNodeModelKey(model)" :label="model.label" :value="getNodeModelKey(model)" /></el-select></el-form-item>
              <el-form-item label="每镜头秒数"><el-select v-model="form.duration"><el-option v-for="duration in durations" :key="duration" :label="`${duration} 秒`" :value="duration" /></el-select></el-form-item>
              <el-form-item label="视频分辨率"><el-select v-model="form.resolution"><el-option v-for="resolution in resolutions" :key="resolution" :label="resolution" :value="resolution" /></el-select></el-form-item>
              <el-form-item v-if="selectedVideo?.audio === 'optional'" label="保留模型生成的音频"><el-switch v-model="form.generateAudio" /></el-form-item>
            </div>
            <modelForm v-model="form.imageOther" :rules="selectedImage?.rules" />
            <modelForm v-model="form.videoOther" :rules="selectedVideo?.rules" />
          </el-form>
          <p class="autoHint">预计 {{ form.shotCount }} 个镜头、约 {{ form.shotCount * (form.duration || 0) }} 秒；另会生成剧本涉及的角色和场景参考图。所有模型调用沿用平台价格和账户余额。</p>
          <p class="autoHint">自动分镜完成并提交后台后，服务端会继续生成素材和合成；之后可关闭页面。视频模型支持并开启原生音频时，声音会随视频生成并保留，无需额外调用配音模型；对白与口型效果以模型输出为准。</p>
          <el-button type="primary" :disabled="!canCreate || actionBusy || busy" :loading="actionBusy" @click="perform(start)">开始自动生集</el-button>
          <p v-if="!textModels.length || !imageModels.length || !videoModels.length" class="autoHint">需要可用的文本、图片和支持单图参考的视频模型。可在管理后台核对配置后刷新模型。</p>
        </template>
        <template v-else>
          <div class="runHeading"><div><h2>{{ current.config.name }}</h2><p>{{ current.config.shotCount }} 个镜头 · 每镜头 {{ current.config.duration }} 秒 · {{ current.config.ratio }}</p></div><el-tag :type="current.state === 'complete' ? 'success' : current.state === 'failed' ? 'danger' : 'info'">{{ current.handedOff ? '已转到制作台' : stateLabels[current.state] }}</el-tag></div>
          <ol class="stageList" aria-label="生成阶段"><li v-for="(label, key) in autoStageLabels" :key="key" :class="{ selected: current.stage === key }" :aria-current="current.stage === key ? 'step' : undefined"><strong>{{ label }}</strong><small>{{ stageProgress[key] }}</small></li></ol>
          <p class="progressState" role="status" aria-live="polite">{{ current.message }}</p>
          <p class="autoHint">已完成 {{ current.steps.filter(step => step.output).length }} / {{ current.steps.length }} 项素材。结果和任务标识已保存到当前项目。</p>
          <div class="runActions">
            <el-button v-if="backgroundActive" type="danger" :loading="cancelling" @click="cancelBackground">取消后台任务</el-button>
            <template v-else>
              <el-button v-if="!current.handedOff && current.state !== 'complete'" type="primary" :disabled="actionBusy" @click="perform(() => execute())">{{ current.planning.length || current.steps.length ? '复查并继续' : '开始生成' }}</el-button>
              <el-button v-if="!current.handedOff && !current.production && current.planning.length" :disabled="actionBusy" @click="perform(replan)">重新规划分镜</el-button>
              <el-button v-if="current.production" :disabled="actionBusy || current.state === 'running' || backgroundActive" @click="perform(handoff)">{{ current.handedOff ? '打开制作台' : '转到制作台精修' }}</el-button>
              <el-button :disabled="actionBusy" @click="perform(reloadCurrent)">重新读取</el-button>
              <el-button @click="perform(downloadDraft)">下载记录</el-button>
            </template>
          </div>
          <div v-if="current.result" class="filmResult"><h3>整集粗剪</h3><div class="runActions"><el-button @click="perform(previewFilm)">预览成片</el-button><el-button @click="perform(() => download(current!.result!.videoPath, 'mp4'))">下载 MP4</el-button><el-button v-if="current.result.subtitlesPath" @click="perform(() => download(current!.result!.subtitlesPath, 'srt'))">下载字幕 SRT</el-button></div><videoPlayer v-if="previewUrl" :src="previewUrl" :readOnly="true" label="自动生集粗剪预览" /></div>
          <el-collapse v-if="current.production" class="shotOverview"><el-collapse-item title="查看自动分镜" name="shots"><article v-for="(shot, index) in current.production.episodes[0]?.shots" :key="shot.id" class="shotCard"><strong>{{ index + 1 }}. {{ shot.name }}</strong><p>{{ shot.prompt }}</p><p v-if="shot.camera">{{ shot.camera }}</p><p v-if="shot.dialogue">{{ shot.dialogue }}</p></article></el-collapse-item></el-collapse>
          <div class="stepList"><article v-for="step in current.steps" :key="step.nodeId" class="stepRow"><div><strong>{{ kindLabels[step.kind] }} · {{ step.label }}</strong><p>{{ step.output ? '已完成' : step.attempts.at(-1) ? taskStateLabels[step.attempts.at(-1)!.state] : '等待生成' }}</p><p v-if="step.attempts.at(-1)?.error" class="errorState">{{ step.attempts.at(-1)!.error }}</p><small v-if="step.attempts.length">任务：{{ step.attempts.at(-1)!.taskId }}</small></div><el-button v-if="!step.output && !current.handedOff && ['failed', 'cancelled'].includes(step.attempts.at(-1)?.state ?? '')" :disabled="busy || actionBusy || backgroundActive" @click="perform(() => retry(step.nodeId))">重试此步骤</el-button></article></div>
        </template>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, reactive, ref, shallowRef, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { findNodeModel, getNodeModelIdentity, getNodeModelKey, useNodeAi, type NodeAiModel, type NodeMediaModel } from "@toonflow/nodes-scaffold/nodeAi";
import { getModelFormValues } from "@toonflow/node-shared/useModelForm";
import modelForm from "@toonflow/node-shared/modelForm";
import videoPlayer from "@toonflow/node-video/videoPlayer";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import particleBackdrop from "@/components/particleBackdrop.vue";
import saveFile from "@/lib/saveFile";
import { documentError } from "../document/documentSession";
import type { ProductionData } from "../production/productionData";
import { autoConfigSchema, autoMaxBytes, autoRoot, autoRunPath, autoStageLabels, createAutoRun, parseAutoRun, singleImageMode, type AutoEpisodeConfig, type AutoEpisodeRun } from "./autoEpisodeData";
import { useAutoEpisodeRunner } from "./autoEpisodeRunner";

const props = defineProps<{ directory: string; importProduction: (data: ProductionData) => Promise<void>; openProduction: (episodeId: string) => Promise<unknown> }>();
const files = useWorkspaceFiles(props.directory);
const ai = useNodeAi({ onModelsChanged: loadModels });
const { current, busy, backgroundActive, saving, dirty, error, create, load, execute, cancel, clearCurrent, refreshDisk, flushSave } = useAutoEpisodeRunner(props.directory, ai);
const history = ref<(Pick<AutoEpisodeRun, "id" | "state" | "createdAt"> & { name: string })[]>([]);
const loading = ref(false);
const historyError = ref("");
const actionError = ref("");
const actionBusy = ref(false);
const cancelling = ref(false);
const textModels = ref<NodeAiModel[]>([]);
const mediaModels = shallowRef<NodeMediaModel[]>([]);
const imageModels = computed(() => mediaModels.value.filter(model => model.type === "image" && model.mode?.some(mode => mode === "singleImage" || mode === "multiReference")));
const videoModels = computed(() => mediaModels.value.filter(model => model.type === "video" && singleImageMode(model) && model.durationResolutionMap?.some(entry => entry.duration.some(value => value >= 5))));
const form = reactive({ name: "", script: "", style: "", shotCount: 6, duration: 5, ratio: "9:16", imageSize: "", resolution: "", textModel: "", imageModel: "", videoModel: "", imageOther: {} as Record<string, unknown>, videoOther: {} as Record<string, unknown>, generateAudio: true });
const selectedImage = computed(() => findNodeModel(imageModels.value, form.imageModel));
const selectedVideo = computed(() => findNodeModel(videoModels.value, form.videoModel));
const imageSizes = computed(() => selectedImage.value?.imageSizes ?? []);
const ratios = computed(() => ["9:16", "16:9", "1:1"].filter(ratio => !selectedImage.value?.imageRatios?.length || selectedImage.value.imageRatios.includes(ratio)));
const durations = computed(() => [...new Set(selectedVideo.value?.durationResolutionMap?.flatMap(entry => entry.duration) ?? [])].filter(value => Number.isInteger(value) && value >= 5 && value <= 600).sort((left, right) => left - right));
const resolutions = computed(() => [...new Set(selectedVideo.value?.durationResolutionMap?.filter(entry => entry.duration.includes(form.duration)).flatMap(entry => entry.resolution) ?? [])].sort((left, right) => Number.parseFloat(left) - Number.parseFloat(right)));
const canCreate = computed(() => !!form.name.trim() && !!form.script.trim() && !!findNodeModel(textModels.value, form.textModel) && !!selectedImage.value && !!selectedVideo.value && !!form.imageSize && !!form.resolution && Number.isSafeInteger(form.shotCount) && form.shotCount > 0);
const stateLabels = { ready: "等待开始", running: "后台处理中", paused: "已暂停", failed: "待处理", complete: "已完成" };
const taskStateLabels = { submitting: "正在提交／待核对", running: "生成中", interrupted: "已中断／待核对", succeeded: "已生成，待同步", failed: "失败", cancelled: "已取消" };
const kindLabels = { character: "角色参考", scene: "场景参考", image: "镜头画面", video: "镜头视频" };
const stageProgress = computed(() => {
  const run = current.value;
  if (!run) return {} as Record<keyof typeof autoStageLabels, string>;
  const runSteps = run.steps;
  const planning = run.planning.at(-1)?.state;
  const planningStatus = planning === "received" ? run.production ? "已完成" : "结果待校验"
    : planning === "submitted" ? "请求中／待核对" : planning === "uncertain" ? "结果待核对" : "待处理";
  function summarize(kinds: AutoEpisodeRun["steps"][number]["kind"][]) {
    const steps = runSteps.filter(step => kinds.includes(step.kind));
    const completed = steps.filter(step => step.output).length;
    const pending = steps.filter(step => !step.output && !step.attempts.length).length;
    const running = steps.filter(step => !step.output && ["submitting", "running", "succeeded"].includes(step.attempts.at(-1)?.state ?? "")).length;
    const uncertain = steps.filter(step => !step.output && step.attempts.at(-1)?.state === "interrupted").length;
    const failed = steps.filter(step => !step.output && step.attempts.at(-1)?.state === "failed").length;
    const cancelled = steps.filter(step => !step.output && step.attempts.at(-1)?.state === "cancelled").length;
    return `${completed}/${steps.length} 完成 · ${pending} 待处理 · ${running} 处理中／待同步 · ${uncertain} 待核对 · ${failed} 失败 · ${cancelled} 已取消`;
  }
  const renderStatus = run.result ? "已完成" : run.state === "running" && run.stage === "rendering" ? "合成中"
    : run.state === "failed" && run.stage === "rendering" ? "失败／待处理" : run.production && runSteps.every(step => step.output) ? "待合成" : "待处理";
  return {
    planning: planningStatus,
    references: summarize(["character", "scene"]),
    images: summarize(["image"]),
    videos: summarize(["video"]),
    rendering: renderStatus,
    complete: run.result ? "已完成" : "待处理",
  };
});
const previewUrl = ref("");
let previewFile: ReturnType<typeof files.acquireUrl> | undefined;
const lifetime = new AbortController();
let modelsPending: Promise<void> | undefined;

// 模型能力变化只调整新建表单；已创建任务继续使用其冻结配置和原任务标识。
watch(selectedImage, model => {
  if (!model) return;
  if (!imageSizes.value.includes(form.imageSize)) form.imageSize = imageSizes.value[0] ?? "";
  if (!ratios.value.includes(form.ratio)) form.ratio = ratios.value[0] ?? "";
  form.imageOther = getModelFormValues(model, {});
});
watch(selectedVideo, model => { if (model) { form.videoOther = getModelFormValues(model, {}); form.generateAudio = model.audio === true || model.audio === "optional"; } });
watch(durations, values => { if (!values.includes(form.duration)) form.duration = values[0] ?? 5; });
watch(resolutions, values => { if (!values.includes(form.resolution)) form.resolution = values[0] ?? ""; });

function loadModels() {
  if (modelsPending) return modelsPending;
  modelsPending = Promise.all([ai.getModels(), ai.getMediaModels()]).then(([text, media]) => {
    textModels.value = text;
    mediaModels.value = media;
    if (!form.textModel && text[0]) form.textModel = getNodeModelKey(text[0]);
    if (!form.imageModel && imageModels.value[0]) form.imageModel = getNodeModelKey(imageModels.value[0]);
    if (!form.videoModel && videoModels.value[0]) form.videoModel = getNodeModelKey(videoModels.value[0]);
  }).finally(() => { modelsPending = undefined; });
  return modelsPending;
}
function refreshOpenModels(visible: boolean) { if (visible) void perform(loadModels); }
async function perform(action: () => Promise<unknown>) {
  if (actionBusy.value) return;
  actionBusy.value = true;
  actionError.value = "";
  try { await action(); }
  catch (cause) { actionError.value = documentError(cause); }
  finally { actionBusy.value = false; }
}
async function confirm(message: string) {
  return ElMessageBox.confirm(message, "自动生集", { confirmButtonText: "继续", cancelButtonText: "取消", closeOnClickModal: false }).then(() => true, () => false);
}
async function refresh() {
  if (loading.value) return;
  loading.value = true;
  historyError.value = "";
  try {
    const root = await files.list("", lifetime.signal);
    if (!root.entries.some(entry => entry.path === autoRoot && entry.type === "directory")) { history.value = []; return; }
    const items = (await files.list(autoRoot, lifetime.signal)).entries.filter(entry => entry.type === "directory" && /^run[a-f0-9]{32}$/.test(entry.name));
    if (items.length > 1000) throw new Error("当前项目超过 1000 条自动生集记录，请拆分项目");
    const loaded: { id: string; name: string; state: AutoEpisodeRun["state"]; createdAt: number }[] = [];
    let unreadable = 0;
    for (const item of items) {
      try {
        const snapshot = await files.readTextSnapshot(`${item.path}/run.json`, { maxBytes: autoMaxBytes, signal: lifetime.signal });
        const run = parseAutoRun(JSON.parse(snapshot.text));
        if (autoRunPath(run.id) !== `${item.path}/run.json`) throw new Error("记录标识不一致");
        loaded.push({ id: run.id, name: run.config.name, state: run.state, createdAt: run.createdAt });
      } catch (cause) { lifetime.signal.throwIfAborted(); unreadable++; }
    }
    history.value = loaded.sort((left, right) => right.createdAt - left.createdAt);
    if (unreadable) historyError.value = `${unreadable} 条记录暂不可读，原文件已保留。`;
  } finally { loading.value = false; }
}
function clearPreview() { previewFile?.release(); previewFile = undefined; previewUrl.value = ""; }
async function openRun(id: string, discardDraft = false) {
  if (dirty.value && !discardDraft) throw new Error("当前记录尚未保存，请先重试保存或下载草稿");
  clearPreview();
  await load(id);
}
async function reloadCurrent() {
  const id = current.value?.id;
  if (!id) return;
  if (dirty.value && !await confirm("将放弃当前未保存草稿并读取服务端记录；如需保留草稿，请先下载。确认继续？")) return;
  await openRun(id, true);
}
async function newEpisode() {
  if (dirty.value) throw new Error("当前记录尚未保存，请先重试保存或下载草稿");
  clearPreview();
  clearCurrent();
  await loadModels();
}
async function start() {
  const text = findNodeModel(textModels.value, form.textModel);
  const image = selectedImage.value;
  const video = selectedVideo.value;
  if (!text || !image || !video) throw new Error("请先选择文本、图片和图生视频模型");
  const config = autoConfigSchema.parse({ ...form, textModel: getNodeModelIdentity(text), imageModel: getNodeModelIdentity(image), videoModel: getNodeModelIdentity(video), mode: singleImageMode(video) }) as AutoEpisodeConfig;
  const price = (model: NodeAiModel | NodeMediaModel) => "priceLabel" in model && typeof model.priceLabel === "string"
    ? model.priceLabel : "未提供精确计价说明，用量／金额未知";
  const estimate = [
    `文本模型 ${text.providerLabel} / ${text.label}：${price(text)}`,
    `图片模型 ${image.providerLabel} / ${image.label}：${price(image)}`,
    `视频模型 ${video.providerLabel} / ${video.label}：${price(video)}`,
  ].join("\n");
  if (!await confirm(`将自动规划 ${config.shotCount} 个镜头，生成 ${config.shotCount} 张镜头画面及 ${config.shotCount} 段、每段 ${config.duration} 秒的视频，再合成约 ${config.shotCount * config.duration} 秒粗剪。角色与场景数量由剧本规划决定，目前未知；文本 token 用量也未知，因此不提供整单固定总价。\n\n${estimate}\n\n实际费用按平台模型网关与账户账务结算。提交后台后可关闭页面。`)) return;
  await create(createAutoRun(config));
  await refresh();
  await execute();
  await refresh();
}
async function replan() {
  if (!await confirm("重新规划会再次调用文本模型并计费；上一次未取得结果的请求仍可能产生费用。确认继续？")) return;
  await execute({ replan: true });
  await refresh();
}
async function retry(nodeId: string) {
  if (!await confirm("将为这个已失败或取消的步骤新建生成任务并计费。旧任务及账务记录保留；取消不保证上游停止计费。确认继续？")) return;
  await execute({ retryStep: nodeId });
  await refresh();
}
async function cancelBackground() {
  if (cancelling.value || !await confirm("将停止自动生集并保留已完成素材。正在执行的上游请求可能仍产生费用，取消不保证退款。确认取消？")) return;
  cancelling.value = true;
  actionError.value = "";
  try { await cancel(); }
  catch (cause) { actionError.value = documentError(cause); }
  finally { cancelling.value = false; }
}
async function handoff() {
  const run = current.value;
  if (!run?.production) return;
  if (run.state === "running" || backgroundActive.value) throw new Error("后台自动生集尚未完成，请等待或先取消任务");
  if (!run.handedOff && !await confirm("将已生成的剧本、分镜、角色场景和素材加入制作台；此自动任务交由手动精修，之后不再自动推进。确认继续？")) return;
  await refreshDisk();
  const savedRun = current.value;
  if (!savedRun?.production) return;
  if (savedRun.state === "running" || backgroundActive.value) throw new Error("后台自动生集尚未完成，请等待或先取消任务");
  await props.importProduction(savedRun.production);
  savedRun.handedOff = true;
  await flushSave();
  await props.openProduction(savedRun.production.episodes[0]!.id);
  ElMessage.success("已加入制作台，可继续编辑分镜和画布");
}
async function previewFilm() {
  if (!current.value?.result) return;
  clearPreview();
  const entry = previewFile = files.acquireUrl(current.value.result.videoPath, "video/mp4");
  const url = await entry.url;
  if (!lifetime.signal.aborted && previewFile === entry) previewUrl.value = url;
}
async function download(path: string, extension: string) {
  await saveFile(new Blob([await files.read(path)], { type: extension === "mp4" ? "video/mp4" : "application/x-subrip" }), `${current.value!.config.name}.${extension}`);
}
async function downloadDraft() {
  if (current.value) await saveFile(new Blob([JSON.stringify(current.value, null, 2)], { type: "application/json" }), "autoEpisodeDraft.json");
}
onMounted(() => { void perform(async () => { await Promise.all([loadModels(), refresh()]); }); });
onScopeDispose(() => { lifetime.abort(); clearPreview(); });
defineExpose({ flushSave, busy: computed(() => busy.value || actionBusy.value || saving.value), backgroundActive, dirty });
</script>

<style scoped lang="scss">
.autoEpisodePanel {
  position: relative;
  min-height: 0; width: 100%; overflow: auto; box-sizing: border-box; padding: 28px; background: var(--el-bg-color); container: autoEpisode / inline-size;

  // ACT: 极光背景：两团琥珀光晕缓慢漂移，纯 CSS 实现，不拦截事件。
  &::before {
    content: "";
    position: absolute;
    inset: 0;
    background:
      radial-gradient(42% 38% at 22% 18%, color-mix(in srgb, var(--el-color-primary) 16%, transparent), transparent 70%),
      radial-gradient(36% 34% at 78% 62%, rgba(255, 138, 85, 0.1), transparent 70%);
    animation: flAurora 18s ease-in-out infinite alternate;
    pointer-events: none;
  }

  // ACT: 粒子背景保持绝对定位铺底，其余子元素才提升层级，避免背景占位挤走内容。
  > *:not(.particleBackdrop) { position: relative; }

  @media (prefers-reduced-motion: reduce) {
    &::before { animation: none; }
  }
  .autoHeader { display: flex; align-items: center; justify-content: space-between; gap: 20px; max-width: 1400px; margin: 0 auto 28px; h1 { margin: 0 0 10px; font-size: 26px; background: linear-gradient(100deg, var(--el-text-color-primary) 35%, var(--el-color-primary) 50%, var(--el-text-color-primary) 65%); background-size: 220% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: flShine 5s linear infinite; } @media (prefers-reduced-motion: reduce) { h1 { animation: none; background: none; color: inherit; } } p { margin: 0; color: var(--el-text-color-secondary); line-height: 1.8; } }
  .autoLayout { display: grid; grid-template-columns: 210px minmax(0, 1fr); gap: 26px; max-width: 1400px; margin: auto;
    .runSidebar { border-right: 1px solid var(--el-border-color-light); padding-right: 18px; .sidebarHeader { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; } .runItem { display: block; width: 100%; text-align: left; padding: 14px; margin: 0 0 10px; border: 1px solid var(--fl-glass-edge); border-radius: 10px; background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass); box-shadow: inset 0 1px 0 var(--fl-glass-inset); color: var(--el-text-color-primary); cursor: pointer; position: relative; overflow: hidden; &::after { content: ""; position: absolute; inset: 0; border-radius: inherit; background: radial-gradient(180px circle at 28% 18%, color-mix(in srgb, var(--el-color-primary) 24%, transparent), transparent 70%); opacity: 0; transition: opacity var(--fl-duration) var(--fl-ease); pointer-events: none; } &:hover::after { opacity: 1; } strong, span { display: block; overflow-wrap: anywhere; } span { margin-top: 8px; font-size: 12px; color: var(--el-text-color-secondary); } &.selected { border-color: var(--el-color-primary); background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass-hi); } &.selected::before { content: ""; position: absolute; inset: -1px; z-index: 1; padding: 1px; border-radius: inherit; background: conic-gradient(from var(--fl-angle), transparent 62%, var(--el-color-primary) 88%, color-mix(in srgb, var(--el-color-primary) 40%, transparent) 100%); -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; animation: flSpin 3.2s linear infinite; pointer-events: none; } &:disabled { cursor: default; opacity: 0.6; } &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; } } }
    .autoContent { min-width: 0; .autoForm { .formGrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 22px; .el-select, .el-input-number { width: 100%; } } } .autoHint { font-size: 13px; line-height: 1.9; color: var(--el-text-color-secondary); } .draftActions, .runActions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 16px 0; .el-button { margin: 0; } } .runHeading { display: flex; justify-content: space-between; align-items: center; gap: 12px; h2 { margin-top: 0; } p { color: var(--el-text-color-secondary); } } .stageList { list-style: none; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; li { border: 1px solid var(--fl-glass-edge); border-radius: 8px; padding: 9px 12px; font-size: 13px; color: var(--el-text-color-secondary); background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass); &.selected { border-color: var(--el-color-primary); background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass-hi); color: var(--el-color-primary); } } } .progressState { padding: 16px; border: 1px solid var(--fl-glass-edge); background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass); box-shadow: inset 0 1px 0 var(--fl-glass-inset); border-radius: 10px; overflow-wrap: anywhere; } .filmResult { border: 1px solid var(--el-color-primary); background: linear-gradient(160deg, var(--fl-glass-shine), transparent 40%), var(--fl-glass); box-shadow: inset 0 1px 0 var(--fl-glass-inset); border-radius: 12px; padding: 20px; margin: 24px 0; .videoPlayer { max-width: 800px; margin-top: 18px; } } .shotOverview { margin-top: 24px; .shotCard { padding: 14px 0; border-bottom: 1px solid var(--el-border-color-light); p { white-space: pre-wrap; line-height: 1.8; } } } .stepList { .stepRow { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 0; border-bottom: 1px solid var(--el-border-color-light); min-width: 0; > div { min-width: 0; } p, small { margin: 8px 0 0; color: var(--el-text-color-secondary); overflow-wrap: anywhere; } } } }
  }
  .errorState { color: var(--el-color-danger); line-height: 1.8; overflow-wrap: anywhere; }
  .autoLayout .autoContent .stageList li { display: grid; gap: 5px; min-width: 130px; max-width: 100%; }
  .autoLayout .autoContent .stageList li small { line-height: 1.5; overflow-wrap: anywhere; }
  @media (max-width: 1050px) { padding: 24px 16px; .autoLayout { grid-template-columns: 1fr; .runSidebar { border-right: 0; border-bottom: 1px solid var(--el-border-color-light); padding: 0 0 14px; .runItem { display: inline-block; width: auto; min-width: 160px; margin-right: 10px; } } } }
  @container autoEpisode (max-width: 650px) { .autoHeader { align-items: flex-start; flex-direction: column; padding-top: 18px; } .autoLayout { grid-template-columns: 1fr; .runSidebar { border-right: 0; border-bottom: 1px solid var(--el-border-color-light); padding: 0 0 14px; } .autoContent .autoForm .formGrid { grid-template-columns: 1fr; } } }
}
</style>
