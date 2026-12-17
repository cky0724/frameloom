<template>
  <section ref="panel" class="episodeAssembly" aria-label="配音、字幕与整集成片">
    <header class="assemblyHeader">
      <div><h2>{{ episode.name }} · 配音与成片</h2><p>按分镜表顺序剪辑，时间单位为秒。音量 0 为静音，1 为原音量。</p></div>
      <div class="assemblyActions">
        <el-button v-if="working || rendering" :disabled="cancelling || renderTask?.state === 'cancelling'" @click="cancel">{{ cancelling ? '正在停止…' : '停止处理' }}</el-button>
        <el-button v-else type="primary" :disabled="disabled || !episode.shots.length || !renderHistoryLoaded" @click="perform(exportFilm)">导出整集 MP4</el-button>
        <el-button text :disabled="working || renderLoading" @click="refreshRender">刷新成片状态</el-button>
      </div>
    </header>
    <p v-if="progress || renderTask" class="progressState" role="status" aria-live="polite">{{ progress || renderTask?.message }}<span v-if="rendering"> · 后台处理已启动，关闭或刷新页面后继续，可在“任务”中查看。</span></p>
    <p v-if="errorMessage || renderError" class="errorState" role="alert">{{ errorMessage || renderError }}</p>
    <fieldset class="assemblyFields" :disabled="disabled || working || rendering">
      <el-form labelPosition="top" :disabled="disabled || working || rendering">
        <div class="settingsRow">
          <el-form-item label="成片画幅"><el-select v-model="assembly.size"><el-option label="竖屏 720 × 1280" value="portrait" /><el-option label="横屏 1280 × 720" value="landscape" /><el-option label="方形 720 × 720" value="square" /></el-select></el-form-item>
          <el-form-item label="字幕写入画面"><el-switch v-model="assembly.burnSubtitles" /></el-form-item>
          <el-form-item label="字幕字号"><el-input-number v-model="assembly.fontSize" :min="12" :max="36" :step="1" :precision="0" /></el-form-item>
          <div class="durationSummary"><strong>{{ totalDuration.toFixed(2) }} 秒</strong><span>{{ episode.shots.length }} 个镜头 · 24 fps</span></div>
        </div>
        <div class="musicSection">
          <el-form-item label="背景音乐">
            <div class="mediaSource"><span>{{ assembly.musicPath || '未选择' }}</span><label class="filePicker">上传音乐<input type="file" accept="audio/*" :disabled="disabled || working || rendering" @change="upload($event, undefined, 'music')" /></label><el-button v-if="assembly.musicPath" text @click="assembly.musicPath = ''">取消使用</el-button></div>
          </el-form-item>
          <div class="settingsRow">
            <el-form-item label="音乐截取起点"><el-input-number v-model="assembly.musicStart" :min="0" :max="86400" :precision="3" :step="0.1" /></el-form-item>
            <el-form-item label="音乐音量"><el-input-number v-model="assembly.musicVolume" :min="0" :max="2" :precision="2" :step="0.05" /></el-form-item>
          </div>
          <p class="assemblyHint">音乐从整集开头播放一次；不足的部分保持静音，超出的部分按成片时长截取。</p>
        </div>
      </el-form>
      <el-collapse class="assemblyShots">
        <el-collapse-item v-for="(shot, index) in episode.shots" :key="shot.id" :name="shot.id">
          <template #title><span class="shotIndex">{{ String(index + 1).padStart(2, '0') }}</span><strong>{{ shot.name }}</strong><span class="shotTiming">{{ shotOffset(index).toFixed(2) }}–{{ (shotOffset(index) + (shot.edit?.duration ?? 5)).toFixed(2) }} 秒</span></template>
          <el-form v-if="shot.edit" labelPosition="top" :disabled="disabled || working || rendering">
            <el-form-item label="镜头视频">
              <div class="mediaSource"><span>{{ shot.edit.videoPath || '未选择' }}</span><el-button :disabled="!shot.video" @click="perform(() => importNodeMedia(shot, 'video'))">取画布视频</el-button><label class="filePicker">上传视频<input type="file" accept="video/*" :disabled="disabled || working || rendering" @change="upload($event, shot, 'video')" /></label></div>
            </el-form-item>
            <div class="settingsRow">
              <el-form-item label="视频截取起点"><el-input-number v-model="shot.edit.videoStart" :min="0" :max="86400" :precision="3" :step="0.1" /></el-form-item>
              <el-form-item label="镜头时长"><el-input-number v-model="shot.edit.duration" :min="0.1" :max="600" :precision="3" :step="0.5" /></el-form-item>
              <el-form-item label="视频原声音量"><el-input-number v-model="shot.edit.originalVolume" :min="0" :max="2" :precision="2" :step="0.1" /></el-form-item>
            </div>
            <el-form-item label="配音节点">
              <div class="voiceBinding">
                <el-select :modelValue="referenceKey(shot.voice ?? null)" clearable filterable @update:modelValue="key => bindVoice(shot, key)">
                  <el-option v-if="shot.voice && !audioNodes.some(node => nodeKey(node) === referenceKey(shot.voice!))" :value="referenceKey(shot.voice)" label="原节点暂不可用，请刷新参考列表" disabled />
                  <el-option v-for="node in audioNodes" :key="nodeKey(node)" :value="nodeKey(node)" :label="`${node.canvasPath} / ${node.label}`" />
                </el-select>
                <el-button @click="perform(() => prepareVoice(shot))">{{ shot.voice ? '同步对白到配音节点' : '创建配音节点' }}</el-button>
              </div>
            </el-form-item>
            <el-form-item label="配音音频">
              <div class="mediaSource"><span>{{ shot.edit.voicePath || '未选择' }}</span><el-button :disabled="!shot.voice" @click="perform(() => importNodeMedia(shot, 'audio'))">取画布配音</el-button><label class="filePicker">上传配音<input type="file" accept="audio/*" :disabled="disabled || working || rendering" @change="upload($event, shot, 'voice')" /></label><el-button v-if="shot.edit.voicePath" text @click="shot.edit.voicePath = ''">取消使用</el-button></div>
            </el-form-item>
            <div class="settingsRow">
              <el-form-item label="配音素材截取起点"><el-input-number v-model="shot.edit.voiceStart" :min="0" :max="86400" :precision="3" :step="0.1" /></el-form-item>
              <el-form-item label="配音截取长度（0 至结尾）"><el-input-number v-model="shot.edit.voiceDuration" :min="0" :max="600" :precision="3" :step="0.1" /></el-form-item>
              <el-form-item label="镜头内配音开始位置"><el-input-number v-model="shot.edit.voiceOffset" :min="0" :max="600" :precision="3" :step="0.1" /></el-form-item>
              <el-form-item label="配音音量"><el-input-number v-model="shot.edit.voiceVolume" :min="0" :max="2" :precision="2" :step="0.1" /></el-form-item>
            </div>
            <div class="captionHeader"><h3>镜头字幕</h3><div><el-button text @click="useDialogue(shot)">从对白分行填入</el-button><el-button text :disabled="!canAddCaption(shot)" @click="addCaption(shot)">新增字幕</el-button></div></div>
            <p class="assemblyHint">字幕时间相对于当前镜头。对白填入后按设置区间等分时间，请试听后逐句调整。</p>
            <div v-for="cue in shot.edit.captions" :key="cue.id" class="captionRow">
              <el-input-number v-model="cue.start" :min="0" :max="600" :precision="3" :step="0.1" aria-label="字幕开始秒数" />
              <span>至</span><el-input-number v-model="cue.end" :min="0" :max="600" :precision="3" :step="0.1" aria-label="字幕结束秒数" />
              <el-input v-model="cue.text" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" :maxlength="2000" aria-label="字幕文本" />
              <el-button text :icon="IconX" aria-label="移除字幕行" @click="shot.edit.captions = shot.edit.captions.filter(item => item.id !== cue.id)" />
            </div>
          </el-form>
        </el-collapse-item>
      </el-collapse>
      <p class="assemblyHint">视频模型生成的原生音轨会随视频保留，可直接调节视频原声音量；配音节点或上传音频仅用于需要额外补录时，无需为普通成片另行调用音频模型。时长按 24 fps 对齐到整帧。成片与处理中间文件保存在项目 exports 目录。</p>
    </fieldset>
    <div v-if="result" class="exportResult">
      <div class="resultHeader"><div><h3>已导出成片</h3><p>{{ result.videoPath }} · {{ result.duration.toFixed(2) }} 秒</p><p v-if="stale" class="staleState">制作设置已修改，需重新导出以应用。</p></div><div class="assemblyActions"><el-button :disabled="working" @click="preview">预览</el-button><el-button :disabled="working" @click="download(result.videoPath, 'mp4')">下载 MP4</el-button><el-button :disabled="working || !result.subtitlesPath" @click="download(result.subtitlesPath, 'srt')">下载字幕 SRT</el-button></div></div>
      <videoPlayer v-if="previewUrl" :src="previewUrl" :readOnly="true" label="整集成片预览" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconX } from "@tabler/icons-vue";
import { createBrowserFfmpeg } from "@toonflow/ffmpeg/browser";
import videoPlayer from "@toonflow/node-video/videoPlayer";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import saveFile from "@/lib/saveFile";
import { documentError } from "../document/documentSession";
import { readCanvasFiles, type DocumentNode } from "../canvas/canvasFiles";
import { emptyEpisodeAssembly, emptyShotEdit, referenceKey, type ProductionEpisode, type ProductionShot } from "./productionData";
import { cancelEpisodeRender, episodeLegacySnapshot, episodeSnapshot, listEpisodeRenders, probeEpisodeMedia, startEpisodeRender, type RenderTask } from "./episodeRender";
import type { ProductionCanvasAccess } from "./shotCanvas";

const props = defineProps<{ episode: ProductionEpisode; directory: string; nodes: DocumentNode[]; disabled: boolean; save: () => Promise<void>; flushCanvases: (directory: string) => Promise<void>; getCanvas: ProductionCanvasAccess }>();
const emit = defineEmits<{ busy: [value: boolean] }>();
const files = useWorkspaceFiles(props.directory);
const panel = ref<HTMLElement>();
const assembly = computed(() => props.episode.assembly!);
const totalDuration = computed(() => props.episode.shots.reduce((sum, shot) => sum + Math.round((shot.edit?.duration ?? 5) * 24) / 24, 0));
const audioNodes = computed(() => props.nodes.filter(node => ["remote-audioNode", "remote-audioGenerationNode"].includes(node.nodeType ?? "")));
const working = ref(false);
const cancelling = ref(false);
const progress = ref("");
const errorMessage = ref("");
const renderTask = ref<RenderTask>();
const renderResult = ref<RenderTask["result"]>();
const renderLoading = ref(false);
const renderError = ref("");
const renderHistoryLoaded = ref(false);
const rendering = computed(() => !!renderTask.value && ["queued", "running", "cancelling"].includes(renderTask.value.state));
const result = computed(() => renderResult.value ?? props.episode.assembly?.latest);
const observer = new AbortController();
let renderTimer: ReturnType<typeof setTimeout> | undefined;
let renderRevision = 0;
let submission: { taskId: string; source: string } | undefined;
const stale = ref(false);
const previewUrl = ref("");
let previewFile: ReturnType<typeof files.acquireUrl> | undefined;
let controller: AbortController | undefined;
let disposed = false;
let hashRevision = 0;

watch(() => props.episode, episode => {
  controller?.abort();
  episode.assembly ??= emptyEpisodeAssembly();
  for (const shot of episode.shots) shot.edit ??= emptyShotEdit();
  progress.value = "";
  errorMessage.value = "";
}, { immediate: true });
watch(() => props.episode.shots.map(shot => shot.id).join(","), () => { for (const shot of props.episode.shots) shot.edit ??= emptyShotEdit(); });
watch(() => [episodeSnapshot(props.episode), result.value?.sourceHash], async () => {
  const revision = ++hashRevision;
  const snapshots = [episodeSnapshot(props.episode), episodeLegacySnapshot(props.episode)];
  const hashes = await Promise.all(snapshots.map(async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(value => value.toString(16).padStart(2, "0")).join("")));
  if (!disposed && revision === hashRevision) stale.value = !!result.value && !hashes.includes(result.value.sourceHash);
}, { immediate: true });
watch(() => result.value?.videoPath, () => { previewFile?.release(); previewFile = undefined; previewUrl.value = ""; });
watch(() => [props.directory, props.episode.id], () => {
  renderRevision++;
  clearTimeout(renderTimer);
  renderTask.value = undefined;
  renderResult.value = undefined;
  renderHistoryLoaded.value = false;
  submission = undefined;
  void refreshRender();
}, { immediate: true });
onScopeDispose(() => { disposed = true; renderRevision++; observer.abort(); clearTimeout(renderTimer); controller?.abort(); previewFile?.release(); });

async function refreshRender() {
  const revision = ++renderRevision;
  const directory = props.directory;
  const episodeId = props.episode.id;
  clearTimeout(renderTimer);
  renderLoading.value = true;
  try {
    const tasks = await listEpisodeRenders(directory, episodeId, observer.signal);
    if (disposed || revision !== renderRevision) return;
    const pendingSubmission = submission;
    if (pendingSubmission && tasks.some(task => task.taskId === pendingSubmission.taskId)) submission = undefined;
    renderTask.value = tasks.find(task => ["queued", "running", "cancelling"].includes(task.state)) ?? tasks[0];
    renderResult.value = tasks.find(task => task.state === "succeeded")?.result;
    renderHistoryLoaded.value = true;
    renderError.value = "";
    if (rendering.value) renderTimer = setTimeout(() => { void refreshRender(); }, 2000);
  } catch (error) {
    if (!disposed && revision === renderRevision) {
      renderError.value = `成片状态读取失败：${documentError(error)}；可点击“刷新成片状态”重连。`;
      renderTimer = setTimeout(() => { void refreshRender(); }, 5000);
    }
  } finally { if (revision === renderRevision) renderLoading.value = false; }
}

function nodeKey(node: DocumentNode) { return referenceKey({ canvasPath: node.canvasPath, nodeId: node.nodeId }); }
function shotOffset(index: number) { return props.episode.shots.slice(0, index).reduce((sum, shot) => sum + Math.round((shot.edit?.duration ?? 5) * 24) / 24, 0); }
function bindVoice(shot: ProductionShot, key: string) {
  const node = audioNodes.value.find(node => nodeKey(node) === key);
  shot.voice = node ? { canvasPath: node.canvasPath, nodeId: node.nodeId } : null;
}
async function cancel() {
  cancelling.value = true;
  try {
    if (rendering.value && renderTask.value) {
      renderTask.value = await cancelEpisodeRender(props.directory, renderTask.value.taskId);
      await refreshRender();
    } else controller?.abort(new DOMException("已停止本次处理", "AbortError"));
  } catch (error) { errorMessage.value = documentError(error); }
  finally { cancelling.value = false; }
}
async function perform(action: () => Promise<void>) {
  if (working.value || props.disabled) return;
  working.value = true;
  cancelling.value = false;
  errorMessage.value = "";
  controller = new AbortController();
  emit("busy", true);
  try { await props.save(); controller.signal.throwIfAborted(); await action(); }
  catch (error) {
    errorMessage.value = controller.signal.aborted ? "处理已停止，已产生的项目文件保留。" : documentError(error);
  } finally {
    working.value = false;
    cancelling.value = false;
    controller = undefined;
    progress.value = "";
    emit("busy", false);
  }
}
async function upload(event: Event, shot: ProductionShot | undefined, kind: "video" | "voice" | "music") {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  await perform(async () => {
    const extension = file.name.split(".").at(-1)?.toLowerCase();
    if (!file.size || file.size > 100 * 1024 * 1024 || !extension || !/^(mp4|mov|mkv|webm|avi|m4v|mp3|wav|m4a|aac|flac|ogg|opus)$/.test(extension)) throw new Error("请选择不超过 100 MB 的常见视频或音频文件");
    progress.value = "上传并读取媒体信息…";
    try { await files.mkdir("assets"); }
    catch (error) { if ((error as { response?: { status?: number; data?: { data?: { code?: string } } } }).response?.status !== 409 || (error as { response?: { data?: { data?: { code?: string } } } }).response?.data?.data?.code !== "EEXIST") throw error; }
    const path = `assets/media${crypto.randomUUID().replaceAll("-", "")}.${extension}`;
    await files.write(path, file, true, controller!.signal);
    const ffmpeg = await createBrowserFfmpeg(props.directory, controller!.signal);
    const data = await probeEpisodeMedia(ffmpeg, path, controller!.signal);
    const stream = data.streams.find(stream => stream.codec_type === (kind === "video" ? "video" : "audio") && !stream.disposition?.attached_pic);
    const duration = Number(stream?.duration ?? data.format.duration);
    if (!stream || !Number.isFinite(duration) || duration < (kind === "video" ? 0.1 : 0.001)) throw new Error("文件没有可用的媒体轨道；已上传文件保留，可在项目文件中核对");
    if (kind === "music") assembly.value.musicPath = path;
    else if (kind === "video") { shot!.edit!.videoPath = path; shot!.edit!.videoStart = 0; shot!.edit!.duration = Math.min(600, Math.floor(duration * 24) / 24); }
    else { shot!.edit!.voicePath = path; shot!.edit!.voiceStart = 0; shot!.edit!.voiceDuration = 0; }
    await props.save();
  });
}
async function importNodeMedia(shot: ProductionShot, kind: "video" | "audio") {
  const reference = kind === "video" ? shot.video : shot.voice;
  if (!reference) throw new Error("镜头“" + shot.name + "”未关联" + (kind === "video" ? "视频" : "配音") + "画布节点");
  await props.flushCanvases(props.directory);
  controller!.signal.throwIfAborted();
  const [canvas] = await readCanvasFiles(files, reference.canvasPath, { signal: controller!.signal });
  const node = canvas?.data.nodes.find(node => node.id === reference.nodeId);
  const output = node?.data?.outputs?.[kind];
  if (output?.dataType !== (kind === "video" ? "VIDEO" : "AUDIO") || typeof output.value?.url !== "string") throw new Error("镜头“" + shot.name + "”的节点尚未产出可用" + (kind === "video" ? "视频" : "配音") + "，请生成并保存画布后再取回");
  const path = output.value.url;
  const ffmpeg = await createBrowserFfmpeg(props.directory, controller!.signal);
  const media = await probeEpisodeMedia(ffmpeg, path, controller!.signal);
  const stream = media.streams.find(stream => stream.codec_type === kind && !stream.disposition?.attached_pic);
  const duration = Number(stream?.duration ?? media.format.duration);
  if (!stream || !Number.isFinite(duration) || duration < (kind === "video" ? 0.1 : 0.001)) throw new Error("镜头“" + shot.name + "”的节点素材不包含有效" + (kind === "video" ? "视频" : "配音") + "或时长");
  if (kind === "video") { shot.edit!.videoPath = path; shot.edit!.videoStart = 0; shot.edit!.duration = Math.min(600, Math.floor(duration * 24) / 24); }
  else { shot.edit!.voicePath = path; shot.edit!.voiceStart = 0; shot.edit!.voiceDuration = 0; }
  await props.save();
}
async function prepareVoice(shot: ProductionShot) {
  if (!shot.dialogue.trim()) throw new Error("请先在分镜表填写对白");
  if (shot.voice && props.nodes.some(node => nodeKey(node) === referenceKey(shot.voice!) && node.nodeType !== "remote-audioGenerationNode")) throw new Error("同步对白需要关联音频生成节点，普通音频节点可直接取回配音使用");
  if (shot.voice && !await ElMessageBox.confirm("将用分镜对白替换关联音频生成节点中的文本，继续？", "同步配音文本", { confirmButtonText: "继续", cancelButtonText: "取消" }).then(() => true, () => false)) return;
  const reference = shot.voice;
  const context = await props.getCanvas(props.directory, reference?.canvasPath || props.episode.canvasPath || undefined, `episode${props.episode.id.replaceAll("-", "")}`);
  if (!props.episode.canvasPath) { props.episode.canvasPath = context.id; await props.save(); }
  if (!shot.voice) {
    const result = await context.call({ name: "addNode", args: { type: "remote-audioGenerationNode", label: `${shot.name} · 配音`.slice(0, 200), position: { x: 1200, y: props.episode.shots.indexOf(shot) * 800 } } }, controller!.signal) as { node: { id: string } };
    shot.voice = { canvasPath: context.id, nodeId: result.node.id };
    await props.save();
  }
  await context.call({ name: "nodeTools", args: { nodeId: shot.voice.nodeId, name: "node:setPrompt", args: { prompt: shot.dialogue } } }, controller!.signal);
  ElMessage.success("配音文本已就绪，请在画布中选择音频模型后生成");
}
function addCaption(shot: ProductionShot) {
  const edit = shot.edit!;
  if (!canAddCaption(shot)) return;
  const start = edit.captions.at(-1)?.end ?? 0;
  edit.captions.push({ id: crypto.randomUUID(), start, end: Math.min(edit.duration, start + 2), text: "" });
}
function canAddCaption(shot: ProductionShot) {
  const edit = shot.edit!;
  const start = edit.captions.at(-1)?.end ?? 0;
  return edit.captions.length < 1000 && Math.round(edit.duration * 1000) > Math.round(start * 1000);
}
async function useDialogue(shot: ProductionShot) {
  const lines = shot.dialogue.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.some(line => line.length > 2000) || lines.length > 1000) { errorMessage.value = "请先填写分镜对白，每行最多 2000 字符"; return; }
  const edit = shot.edit!;
  if (edit.captions.length && !await ElMessageBox.confirm("用分镜对白替换本镜头的字幕行和时间？", "填入字幕", { confirmButtonText: "继续", cancelButtonText: "取消" }).then(() => true, () => false)) return;
  const start = edit.voicePath ? edit.voiceOffset : 0;
  const end = Math.min(edit.duration, edit.voiceDuration ? start + edit.voiceDuration : edit.duration);
  if (end <= start) { errorMessage.value = "配音开始位置须在镜头时长以内"; return; }
  edit.captions = lines.map((text, index) => ({ id: crypto.randomUUID(), text, start: Math.round((start + (end - start) * index / lines.length) * 1000) / 1000, end: Math.round((start + (end - start) * (index + 1) / lines.length) * 1000) / 1000 }));
}
async function exportFilm() {
  const directory = props.directory;
  const episode = JSON.parse(JSON.stringify(props.episode)) as ProductionEpisode;
  const source = episodeSnapshot(episode);
  submission ??= { taskId: crypto.randomUUID(), source };
  if (submission.source !== source) throw new Error("上一次提交结果尚未确认，请刷新成片状态后核对，再导出新设置");
  try {
    const task = await startEpisodeRender(directory, episode, submission.taskId);
    if (!disposed && props.directory === directory && props.episode.id === episode.id) {
      renderTask.value = task;
      submission = undefined;
      await refreshRender();
      ElMessage.success("已提交后台成片，可离开页面后再查看");
    }
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if ([400, 401, 403, 404, 413, 429].includes(status ?? 0)) submission = undefined;
    await refreshRender();
    throw error;
  }
}
async function preview() {
  if (!result.value || working.value) return;
  try {
    previewFile?.release();
    const entry = previewFile = files.acquireUrl(result.value.videoPath, "video/mp4");
    const url = await entry.url;
    if (!disposed && previewFile === entry) previewUrl.value = url;
  } catch (error) { errorMessage.value = documentError(error); }
}
async function download(path: string, extension: string) {
  try { await saveFile(new Blob([await files.read(path)], { type: extension === "mp4" ? "video/mp4" : "application/x-subrip" }), `${props.episode.name}.${extension}`); }
  catch (error) { errorMessage.value = documentError(error); }
}
defineExpose({ scrollTo: () => panel.value?.scrollIntoView({ behavior: "smooth", block: "start" }) });
</script>

<style scoped lang="scss">
.episodeAssembly {
  max-width: 1320px; margin: 36px auto 0; padding-top: 28px; border-top: 1px solid var(--el-border-color); scroll-margin-top: 80px;
  .assemblyHeader, .resultHeader { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; h2, h3 { margin: 0 0 8px; } p { margin: 0; font-size: 12px; color: var(--el-text-color-secondary); overflow-wrap: anywhere; } }
  .assemblyActions { display: flex; gap: 8px; flex-wrap: wrap; .el-button { margin: 0; } }
  .progressState { padding: 12px; background: var(--el-color-primary-light-9); border-radius: 8px; }
  .errorState { color: var(--el-color-danger); overflow-wrap: anywhere; }
  .assemblyFields { border: 0; padding: 20px 0 0; min-width: 0;
    .settingsRow { display: flex; align-items: start; gap: 20px; flex-wrap: wrap; .el-form-item { max-width: 100%; } .durationSummary { margin-left: auto; text-align: right; strong, span { display: block; } span { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 8px; } } }
    .musicSection { padding: 16px; border: 1px solid var(--el-border-color-light); border-radius: 10px; margin-bottom: 20px; }
    .mediaSource { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; width: 100%; span { flex: 1; min-width: 120px; overflow-wrap: anywhere; font-size: 12px; color: var(--el-text-color-secondary); } .el-button { margin: 0; } }
    .filePicker { display: inline-flex; position: relative; align-items: center; padding: 0 12px; height: 30px; border: 1px solid var(--el-border-color); border-radius: var(--el-border-radius-base); font-size: 12px; cursor: pointer; color: var(--el-text-color-primary); input { position: absolute; inset: 0; opacity: 0; width: 100%; cursor: pointer; } &:focus-within { outline: 2px solid var(--el-color-primary); outline-offset: 2px; } }
    .assemblyShots { :deep(.el-collapse-item__header) { gap: 12px; } .shotIndex { color: var(--el-color-primary); } .shotTiming { margin-left: auto; color: var(--el-text-color-secondary); font-size: 12px; } .el-form { padding: 16px 0; } }
    .voiceBinding { display: flex; gap: 12px; flex-wrap: wrap; width: 100%; .el-select { flex: 1; min-width: 180px; } }
    .captionHeader { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; h3 { margin: 0; } }
    .captionRow { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 10px 0; .el-input-number { width: 126px; } .el-textarea { flex: 1; min-width: 180px; } .el-button { margin: 0; } }
  }
  .assemblyHint { font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.8; }
  .exportResult { padding: 20px; border: 1px solid var(--el-color-primary-light-7); border-radius: 10px; margin-top: 20px; .staleState { margin-top: 8px; color: var(--el-color-warning); } .videoPlayer { max-width: 840px; margin-top: 20px; } }
}
</style>
