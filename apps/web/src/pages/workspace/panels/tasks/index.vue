<template>
  <section class="taskPanel" aria-label="项目任务管理">
    <header class="taskHeader"><div><h1>项目任务</h1><p>查看当前项目的生成任务、处理状态、账目和成片记录。</p></div><el-button :loading="loading" :disabled="!!acting" @click="refresh(true)">刷新</el-button></header>
    <el-radio-group v-model="tab" aria-label="任务分类"><el-radio-button value="media">媒体生成</el-radio-button><el-radio-button value="exports">成片导出记录</el-radio-button></el-radio-group>
    <p v-if="errorMessage" class="errorMessage" role="alert">{{ errorMessage }}</p>
    <template v-if="tab === 'media'">
      <p v-if="data" class="taskHint">{{ data.limits.perUser ? `每个账号同时最多 ${data.limits.perUser} 个，` : '' }}平台同时最多 {{ data.limits.platform }} 个媒体任务。上限指本服务正在处理的请求；已取消或状态不明的上游请求仍可能运行和计费。</p>
      <form class="taskFilters" @submit.prevent="applyFilters">
        <el-select v-model="stateFilter" clearable aria-label="任务状态" placeholder="全部状态"><el-option v-for="(label, value) in stateLabels" :key="value" :label="label" :value="value" /></el-select>
        <el-select v-model="typeFilter" clearable aria-label="媒体类型" placeholder="全部类型"><el-option label="图片" value="image" /><el-option label="视频" value="video" /><el-option label="音频" value="audio" /></el-select>
        <el-input v-model="search" clearable :maxlength="256" placeholder="任务 ID、模型或画布" aria-label="搜索任务" /><el-button nativeType="submit" :disabled="!!acting">查询</el-button>
      </form>
      <p v-if="data?.unreadable" class="taskWarning" role="status">{{ data.unreadable }} 条任务记录暂不可读，已保留原文件，请联系管理员核对。</p>
      <p v-if="data && !data.total && !loading" class="taskHint">当前筛选下没有任务。</p>
      <article v-for="task in data?.items" :key="task.taskId" class="taskCard">
        <div class="cardHeader"><div><strong>{{ typeLabels[task.mediaType ?? ''] || '提交前已取消' }}</strong><span class="modelLabel">{{ task.modelId }}</span></div><el-tag :type="task.state === 'succeeded' ? 'success' : task.state === 'failed' ? 'danger' : task.state === 'interrupted' ? 'warning' : 'info'">{{ stateLabels[task.state] }}</el-tag></div>
        <p class="taskStage" role="status">{{ stageLabels[task.stage] || stateLabels[task.state] }}</p>
        <p v-if="task.result && task.result.code !== 200 || task.message" class="taskWarning">{{ task.result?.message || task.message }}</p>
        <dl class="taskDetails"><dt>任务 ID</dt><dd>{{ task.taskId }} <el-button text size="small" @click="perform(() => copy(task.taskId))">复制</el-button></dd><dt>创建／更新</dt><dd>{{ formatTime(task.createdAt) }} ／ {{ formatTime(task.updatedAt) }}</dd><template v-if="task.canvasPath"><dt>画布／节点</dt><dd>{{ task.canvasPath }} ／ {{ task.nodeId || '无关联节点' }}</dd></template><dt>账务</dt><dd>{{ chargeLabel(task) }}</dd><template v-if="task.charge"><dt>账务请求 ID</dt><dd>{{ task.charge.requestId }} <el-button text size="small" @click="perform(() => copy(task.charge!.requestId))">复制</el-button></dd></template></dl>
        <p v-if="task.charge?.status === 'reserved' && task.state !== 'running'" class="taskWarning">预占仍保留。请将任务 ID 和账务请求 ID 提供给管理员核对；取消不代表退款，复查不会重新提交生成。</p>
        <div class="taskActions"><el-button v-if="task.canvasPath && task.nodeId" :disabled="!!acting" @click="locateTask(task)">定位画布节点</el-button><el-button v-if="task.resumable && !task.active" :loading="acting === task.taskId" :disabled="!!acting" @click="control(task, 'resume')">复查原任务</el-button><el-button v-if="task.state === 'running' || task.state === 'interrupted'" :loading="acting === task.taskId" :disabled="!!acting" @click="control(task, 'cancel')">取消本地处理</el-button></div>
        <div v-for="output in task.result?.data ?? []" :key="output.path" class="taskOutput"><span>{{ output.path }}</span><el-button text :disabled="!!acting" @click="perform(() => preview(output))">预览</el-button><el-button text :disabled="!!acting" @click="perform(() => download(output))">下载</el-button></div>
      </article>
      <el-pagination v-if="data?.total" v-model:currentPage="page" :pageSize="20" :total="data.total" layout="prev, pager, next, total" :disabled="loading || !!acting" />
    </template>
    <template v-else>
      <p class="taskHint">成片文件保存在项目 exports 目录，记录包含后台任务和旧版导出。处理失败或取消后文件保留。</p>
      <el-button @click="openProduction">回制作页</el-button>
      <p class="taskHint">新提交的整集合成在服务端运行，关闭或刷新页面后继续；服务重启后会校验并复用已完成步骤。旧版未完成导出仍需手动核对。</p>
      <p v-if="exportsLoaded && !exports.length && !loading" class="taskHint">当前项目没有成片导出记录。</p>
      <article v-for="item in visibleExports" :key="item.path" class="taskCard"><div class="cardHeader"><strong>{{ item.name }}</strong><el-tag :type="item.state === 'succeeded' ? 'success' : 'warning'">{{ item.state === 'unknown' ? '待核对' : stateLabels[item.state] }}</el-tag></div><p class="taskHint">{{ item.createdAt ? formatTime(Date.parse(item.createdAt)) : '创建时间未知' }} · {{ item.path }}</p><p :class="item.state === 'succeeded' ? 'taskHint' : 'taskWarning'">{{ item.message }}</p><el-button v-if="item.taskId && ['queued', 'running', 'cancelling'].includes(item.state)" :disabled="!!acting || item.state === 'cancelling'" @click="cancelRender(item)">{{ item.state === 'cancelling' ? '正在停止…' : '停止后台成片' }}</el-button><div v-for="output in item.outputs" :key="output.path" class="taskOutput"><span>{{ output.path }}</span><el-button v-if="output.mimeType === 'video/mp4'" text @click="perform(() => preview(output))">预览</el-button><el-button text @click="perform(() => download(output))">下载</el-button></div></article>
      <el-pagination v-if="exports.length" v-model:currentPage="exportPage" :pageSize="20" :total="exports.length" layout="prev, pager, next, total" />
    </template>
    <el-dialog v-model="previewVisible" title="任务结果预览" width="min(900px, 92vw)" :destroyOnClose="true" @closed="clearPreview">
      <videoPlayer v-if="previewUrl && previewMedia?.mediaType === 'video'" :src="previewUrl" :readOnly="true" label="任务视频预览" />
      <img v-else-if="previewUrl && previewMedia?.mediaType === 'image'" class="previewImage" :src="previewUrl" alt="生成结果" />
      <audio v-else-if="previewUrl" :src="previewUrl" controls />
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import videoPlayer from "@toonflow/node-video/videoPlayer";
import http from "@/lib/http";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import saveFile from "@/lib/saveFile";
import { cancelEpisodeRender } from "../production/episodeRender";
import { readExportTasks, type ExportTask, type MediaTask, type TaskMedia, type TaskPage } from "./taskData";

const props = defineProps<{ directory: string; active: boolean; focusNode: (directory: string, canvasPath: string, nodeId: string) => Promise<void>; openProduction: () => unknown }>();
const files = useWorkspaceFiles(props.directory);
const tab = ref("media");
const data = ref<TaskPage>();
const exports = ref<ExportTask[]>([]);
const exportsLoaded = ref(false);
const visibleExports = computed(() => exports.value.slice((exportPage.value - 1) * 20, exportPage.value * 20));
const exportPage = ref(1);
const page = ref(1);
const stateFilter = ref("");
const typeFilter = ref("");
const search = ref("");
const filters = ref({ state: "", mediaType: "", search: "" });
const loading = ref(false);
const acting = ref("");
const errorMessage = ref("");
const stateLabels: Record<string, string> = { queued: "后台排队", cancelling: "正在停止", running: "处理中", interrupted: "已中断／待核对", succeeded: "已完成", failed: "失败", cancelled: "已取消" };
const typeLabels: Record<string, string> = { image: "图片生成", video: "视频生成", audio: "音频生成" };
const stageLabels: Record<string, string> = { preparing: "准备请求或等待上游响应", waiting: "已保存恢复信息，等待上游结果", downloading: "正在取回生成结果", saving: "正在保存或结算结果" };
let request: AbortController | undefined;
const lifetime = new AbortController();
let timer: ReturnType<typeof setTimeout> | undefined;
let previewFile: ReturnType<typeof files.acquireUrl> | undefined;
const previewVisible = ref(false);
const previewUrl = ref("");
const previewMedia = ref<TaskMedia>();

function formatTime(time: number) { return time ? new Date(time).toLocaleString("zh-CN", { hour12: false }) : "时间未知"; }
function chargeLabel(task: MediaTask) {
  const charge = task.charge;
  if (!charge) return "尚未关联钱包记录，请以账户账目为准；管理员创作不扣内部余额";
  if (charge.status === "unavailable") return "账务暂不可读，请联系管理员核对";
  return `${{ reserved: "预占", settled: "实扣", released: "已释放预占，本次实扣" }[charge.status]} ${charge.amount} ${charge.currency}`;
}
async function copy(value: string) { await navigator.clipboard.writeText(value); ElMessage.success("已复制"); }
async function locateTask(task: MediaTask) {
  if (!task.canvasPath || !task.nodeId) return;
  try { await props.focusNode(props.directory, task.canvasPath, task.nodeId); }
  catch (error) { ElMessage.error(error instanceof Error ? error.message : "无法定位画布节点"); }
}
async function perform(action: () => unknown) {
  try { errorMessage.value = ""; await action(); }
  catch (error) { if (!lifetime.signal.aborted) errorMessage.value = error instanceof Error ? error.message : "操作失败"; }
}
function stopRefresh() { clearTimeout(timer); request?.abort(); request = undefined; loading.value = false; }
async function refresh(loadHistory = false) {
  stopRefresh();
  if (!props.active || document.hidden || lifetime.signal.aborted) return;
  const current = request = new AbortController();
  loading.value = true;
  try {
    errorMessage.value = "";
    if (tab.value === "exports") {
      const result = await readExportTasks(files, props.directory, current.signal, exportsLoaded.value && !loadHistory ? exports.value : undefined);
      if (request !== current) return;
      exports.value = result;
      exportsLoaded.value = true;
      if (result.some(item => ["queued", "running", "cancelling"].includes(item.state))) timer = setTimeout(() => { void refresh(); }, 2000);
    } else {
      const result = await http<TaskPage>({ method: "POST", url: "/api/ai/media/tasks/list", data: { directory: props.directory, page: page.value, pageSize: 20, ...Object.fromEntries(Object.entries(filters.value).filter(([, value]) => value)) }, signal: current.signal });
      if (request !== current) return;
      data.value = result;
      if (page.value > 1 && (page.value - 1) * 20 >= result.total) { page.value = Math.max(1, Math.ceil(result.total / 20)); return; }
      timer = setTimeout(() => { void refresh(); }, 5000);
    }
  } catch (error) {
    if (!current.signal.aborted) errorMessage.value = error instanceof Error ? error.message : "读取任务失败";
  } finally { if (request === current) { loading.value = false; request = undefined; } }
}
function applyFilters() {
  filters.value = { state: stateFilter.value, mediaType: typeFilter.value, search: search.value.trim() };
  page.value = 1;
  void refresh();
}
async function control(task: MediaTask, action: "resume" | "cancel") {
  if (acting.value) return;
  if (!await ElMessageBox.confirm(action === "cancel" ? "停止本地处理后，上游仍可能继续生成并计费，预占未必退回。确认取消？" : "仅复查并取回原任务结果，不重新提交生成。确认继续？", action === "cancel" ? "取消本地处理" : "复查原任务", { confirmButtonText: "确认", cancelButtonText: "返回", type: "warning" }).then(() => true, () => false)) return;
  acting.value = task.taskId;
  stopRefresh();
  await perform(async () => {
    await http({ method: "POST", url: `/api/ai/media/tasks/${action === "resume" ? "status" : "cancel"}`, data: { directory: props.directory, taskIds: [task.taskId], ...(action === "resume" ? { resume: true } : {}) }, signal: lifetime.signal });
  });
  acting.value = "";
  const operationError = errorMessage.value;
  await refresh();
  if (operationError) errorMessage.value = operationError;
}
async function cancelRender(item: ExportTask) {
  if (!item.taskId || acting.value) return;
  acting.value = item.taskId;
  stopRefresh();
  await perform(() => cancelEpisodeRender(props.directory, item.taskId!));
  acting.value = "";
  await refresh();
}
function clearPreview() { previewFile?.release(); previewFile = undefined; previewUrl.value = ""; previewMedia.value = undefined; }
async function preview(output: TaskMedia) {
  clearPreview();
  const entry = previewFile = files.acquireUrl(output.path, output.mimeType);
  const url = await entry.url;
  if (lifetime.signal.aborted || previewFile !== entry) return;
  previewUrl.value = url;
  previewMedia.value = output;
  previewVisible.value = true;
}
async function download(output: TaskMedia) {
  const content = await files.read(output.path);
  if (lifetime.signal.aborted) return;
  await saveFile(new Blob([content], { type: output.mimeType }), output.path.split("/").at(-1) ?? "output");
}
function visibilityChanged() { if (props.active) { if (document.hidden) stopRefresh(); else void refresh(); } }
watch(() => [props.active, tab.value, page.value], () => { if (props.active) void refresh(); else stopRefresh(); });
onMounted(() => { document.addEventListener("visibilitychange", visibilityChanged); void refresh(); });
onScopeDispose(() => { lifetime.abort(); stopRefresh(); clearPreview(); document.removeEventListener("visibilitychange", visibilityChanged); });
</script>

<style scoped lang="scss">
.taskPanel {
  flex: 1; min-width: 0; width: calc(100% - var(--agentWidth, 0px)); height: 100%; overflow: auto; box-sizing: border-box; padding: 90px 32px 120px;
  .taskHeader { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 20px; h1 { margin: 0 0 8px; } p { margin: 0; color: var(--el-text-color-secondary); } }
  .taskHint, .taskWarning, .errorMessage { font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
  .taskHint { color: var(--el-text-color-secondary); }
  .taskWarning { color: var(--el-color-warning-dark-2); }
  .errorMessage { color: var(--el-color-danger); }
  .taskFilters { display: flex; gap: 10px; margin: 20px 0; flex-wrap: wrap; .el-select { width: 160px; } .el-input { flex: 1; min-width: 180px; max-width: 400px; } }
  .taskCard { border: 1px solid var(--el-border-color); border-radius: 10px; padding: 20px; margin: 16px 0; background: var(--el-bg-color);
    .cardHeader { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; .modelLabel { margin-left: 12px; font-size: 13px; overflow-wrap: anywhere; } }
    .taskStage { font-size: 13px; }
    .taskDetails { display: grid; grid-template-columns: 100px minmax(0, 1fr); gap: 8px; font-size: 12px; align-items: baseline; dt { color: var(--el-text-color-secondary); } dd { margin: 0; overflow-wrap: anywhere; } }
    .taskActions { display: flex; gap: 8px; flex-wrap: wrap; .el-button { margin: 0; } }
    .taskOutput { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; border-top: 1px solid var(--el-border-color-lighter); padding-top: 10px; margin-top: 10px; span { flex: 1; min-width: 160px; overflow-wrap: anywhere; font-size: 12px; } .el-button { margin: 0; } }
  }
  .previewImage { display: block; max-width: 100%; max-height: 70vh; margin: auto; object-fit: contain; }
  audio { max-width: 100%; }
}
@media (max-width: 700px) { .taskPanel { padding: 90px 16px 110px; .taskCard { padding: 14px; .taskDetails { grid-template-columns: 80px minmax(0, 1fr); } } } }
</style>
