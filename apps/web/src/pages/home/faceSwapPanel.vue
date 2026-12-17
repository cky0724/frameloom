<template>
  <details class="facePanel" @toggle="toggle">
    <summary><span>指定人物替换</span><small>AI 重新生成</small></summary>
    <div class="faceContent">
      <p class="faceIntro">选择支持参考视频和参考图片的自有视频模型，描述原片中要替换的人物，并提供对应角色照片。模型会参考原片重新生成画面，不是逐帧换脸，也不保证其他画面、动作、声音或时长与原片完全一致。</p>
      <fieldset :disabled="busy">
        <div class="modelFields">
          <label v-if="models.length" class="controlField"><span>视频模型</span><el-select v-model="modelKey" @change="resetSelection"><el-option v-for="item in models" :key="getNodeModelKey(item)" :value="getNodeModelKey(item)" :label="`${item.providerLabel} / ${item.label}`" /></el-select></label>
          <p v-else-if="loaded" class="modelNotice">没有已配置且声明支持“参考视频 + 参考图片”的自有视频模型。</p>
          <label v-if="durations.length" class="controlField"><span>生成时长</span><el-select v-model="duration"><el-option v-for="item in durations" :key="item" :value="item" :label="`${item} 秒`" /></el-select></label>
          <label class="controlField"><span>画面比例</span><el-select v-model="ratio"><el-option label="横屏 16:9" value="16:9" /><el-option label="竖屏 9:16" value="9:16" /><el-option label="方形 1:1" value="1:1" /></el-select></label>
        </div>
        <label class="consentField"><input v-model="consent" type="checkbox" /><span>我有权使用原片和肖像，并同意把原片、角色照片和描述发送给所选模型供应商处理。</span></label>
        <template v-if="model">
          <section class="peopleSection" aria-label="替换人物">
            <div class="peopleHeading"><div><h3>替换人物</h3><p>用原片中的外观特征区分人物，并为每个人提供一张角色照片。</p></div><el-button :disabled="!canAddPerson" @click="addPerson">添加人物</el-button></div>
            <article v-for="(person, index) in people" :key="person.id" class="faceRow">
              <div class="personHeading"><strong>人物 {{ index + 1 }}</strong><el-button v-if="people.length > 1" text @click="people.splice(index, 1)">移除</el-button></div>
              <label class="controlField"><span>原片人物描述</span><el-input v-model="person.description" maxlength="300" placeholder="例如：画面左侧穿红衣、短发的人" /></label>
              <div class="controlField"><span>新角色照片</span><label class="filePicker"><input type="file" accept="image/jpeg,image/png,image/webp" @change="selectPhoto(index, $event)" /><span>{{ person.file ? "更换照片" : "选择照片" }}</span><small>{{ person.file?.name || "支持 PNG、JPEG、WebP，最大 20 MiB" }}</small></label></div>
            </article>
          </section>
          <label class="controlField instructionsField"><span>额外说明</span><el-input v-model="instructions" type="textarea" :rows="3" maxlength="4000" placeholder="描述替换要求、风格或需要保留的镜头特点" /></label>
          <div class="submitRow"><el-button type="primary" :disabled="!canSubmit || !!pendingId" @click="run(submit)">查看费用并生成</el-button><el-button v-if="pendingId" @click="run(recover)">查询原任务（不重新生成）</el-button><span v-if="notice" role="status">{{ notice }}</span></div>
        </template>
      </fieldset>
      <p v-if="errorText" class="faceError" role="alert">{{ errorText }}</p>
      <video v-if="preview" class="facePreview" :src="preview" controls preload="metadata" />
      <p v-if="outputPath" class="outputPath">已另存至项目：{{ outputPath }}</p>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, onScopeDispose, ref } from "vue";
import { ElMessageBox } from "element-plus";
import { getNodeModelKey, useNodeAi, type NodeMediaModel, type NodeVideoRequest } from "@toonflow/nodes-scaffold/nodeAi";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import http from "@/lib/http";
import { documentError } from "@/pages/workspace/panels/document/documentSession";
import type { VideoRecreationTask } from "./videoRecreationData";

type Person = { id: string; description: string; file?: File };
type TaskRow = { taskId: string; state: string; nodeId?: string; result?: { data?: { path: string; mimeType: string; mediaType: string }[]; message?: string } };
const props = defineProps<{ directory: string; task: VideoRecreationTask; mimeType?: string }>();
const directory = props.directory;
const source = props.task.source;
const nodeId = `faceSwap${props.task.id}`;
const files = useWorkspaceFiles(directory);
const ai = useNodeAi();
const controller = new AbortController();
const signal = controller.signal;
const mimeType = computed(() => ["video/mp4", "video/webm", "video/quicktime"].includes(props.mimeType ?? "") ? props.mimeType : undefined);
const models = ref<NodeMediaModel[]>([]), modelKey = ref("");
const model = computed(() => models.value.find(item => getNodeModelKey(item) === modelKey.value));
function mixedReferenceMode(item: { mode?: unknown[] }) {
  return item.mode?.find(mode => Array.isArray(mode) && mode.some(value => typeof value === "string" && /^videoReference:[1-9]\d*$/.test(value))
    && mode.some(value => typeof value === "string" && /^imageReference:[1-9]\d*$/.test(value))) as (`videoReference:${number}` | `imageReference:${number}` | `audioReference:${number}`)[] | undefined;
}
const referenceMode = computed(() => model.value && mixedReferenceMode(model.value));
const imageLimit = computed(() => Math.min(5, Number(referenceMode.value?.find(value => value.startsWith("imageReference:"))?.split(":")[1] ?? 0)));
const durations = computed(() => [...new Set(model.value?.durationResolutionMap?.flatMap(item => item.duration) ?? [])]
  .filter(value => Number.isInteger(value) && value >= 5 && value <= 600).sort((a, b) => a - b));
const loaded = ref(false), busy = ref(false), consent = ref(false), duration = ref(0), ratio = ref("16:9"), instructions = ref("");
const people = ref<Person[]>([{ id: crypto.randomUUID(), description: "", file: undefined }]);
const pendingId = ref(""), notice = ref(""), errorText = ref(""), preview = ref(""), outputPath = ref("");
let lease: ReturnType<typeof files.acquireUrl> | undefined;
onScopeDispose(() => { controller.abort(); lease?.release(); });
const canSubmit = computed(() => !!model.value && !!referenceMode.value && duration.value > 0 && !!consent.value && people.value.length > 0
  && people.value.length <= imageLimit.value && people.value.every(person => person.description.trim() && person.file));
const canAddPerson = computed(() => people.value.length < imageLimit.value);
function addPerson() { people.value.push({ id: crypto.randomUUID(), description: "", file: undefined }); }
function resetSelection() {
  people.value = [{ id: crypto.randomUUID(), description: "", file: undefined }];
  duration.value = durations.value[0] ?? 0;
}
async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true; errorText.value = "";
  try { await action(); } catch (error) { if (!signal.aborted && error !== "cancel" && error !== "close") errorText.value = documentError(error); }
  finally { busy.value = false; }
}
async function showOutput(item?: { path: string; mimeType: string; mediaType: string }) {
  if (item?.mediaType !== "video") throw new Error("未取得视频成片，请到任务中心核对原任务");
  signal.throwIfAborted(); lease?.release(); lease = files.acquireUrl(item.path, item.mimeType);
  outputPath.value = item.path; preview.value = await lease.url;
}
function toggle(event: Event) {
  if (!(event.target as HTMLDetailsElement).open || loaded.value) return;
  void run(async () => {
    models.value = (await ai.getMediaModels(signal, true)).filter(item => !!mixedReferenceMode(item));
    modelKey.value = models.value[0] ? getNodeModelKey(models.value[0]) : "";
    duration.value = durations.value[0] ?? 0;
    const { items } = await http<{ items: TaskRow[] }>({ method: "POST", url: "/api/ai/media/tasks/list", data: { directory, page: 1, pageSize: 1, mediaType: "video", search: nodeId }, signal });
    const last = items[0];
    if (last?.nodeId === nodeId) {
      if (last.state === "succeeded") await showOutput(last.result?.data?.[0]);
      else if (["running", "interrupted"].includes(last.state)) { pendingId.value = last.taskId; notice.value = `已有生成任务：${last.taskId}`; }
      else notice.value = last.result?.message || "上次生成任务已结束";
    }
    loaded.value = true;
  });
}
function selectPhoto(index: number, event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = "";
  if (!file) return;
  errorText.value = "";
  if (!file.size || file.size > 20 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) { errorText.value = "请选择 20 MiB 以内的 PNG、JPEG 或 WebP 图片"; return; }
  people.value[index]!.file = file;
}
async function submit() {
  const selectedModel = model.value, selectedMode = referenceMode.value;
  if (!selectedModel || !selectedMode || !mimeType.value || !canSubmit.value || pendingId.value) return;
  const images = people.value.map(person => ({ path: `videoRecreation/portrait${crypto.randomUUID()}.${person.file!.type === "image/jpeg" ? "jpg" : person.file!.type.split("/")[1]}`, mimeType: person.file!.type }));
  const prompt = [
    "根据参考视频 {{ref 1}} 重新生成一段视频。尽量参考其镜头顺序、动作节奏、构图和场景。",
    ...people.value.map((person, index) => `将参考视频中“${person.description.trim()}”替换为图片参考 {{ref ${index + 2}}} 中的角色，并尽量保持该角色外观一致。`),
    "其他人物尽量保持不变。此任务是生成式重制，不是逐帧精确换脸。",
    instructions.value.trim(),
  ].filter(Boolean).join("\n");
  const request: NodeVideoRequest = {
    directory, providerId: selectedModel.providerId, modelId: selectedModel.modelId, prompt,
    duration: duration.value, ratio: ratio.value, mode: selectedMode as NodeVideoRequest["mode"],
    outputDirectory: "videoRecreation/generated", images, videos: [{ path: source.path, mimeType: mimeType.value }],
    referenceOrder: [{ type: "video", index: 0 }, ...images.map((_image, index) => ({ type: "image" as const, index }))],
  };
  const quote = await ai.getMediaPrice({ ...request, images: undefined, referenceOrder: undefined, prompt: "参考视频人物替换重制", mediaType: "video" }, signal);
  const mapping = people.value.map((person, index) => `${person.description.trim()} → ${person.file!.name}`).join("；");
  await ElMessageBox.confirm(`模型：${selectedModel.providerLabel} / ${selectedModel.label}；输出时长：${duration.value} 秒；人物映射：${mapping}。原片最长 180 秒，模型将生成所选时长的一段新视频，不保证还原整条原片。图片仅在确认后保存并随生成请求发送。${quote ? `费用：${quote.price}。${quote.tips}` : "费用未知；按平台现行计费策略执行。"}`, "确认生成式人物替换", { confirmButtonText: "确认并生成", cancelButtonText: "取消" });
  for (const [index, person] of people.value.entries()) { signal.throwIfAborted(); await files.write(images[index]!.path, person.file!, true); }
  signal.throwIfAborted(); const taskId = crypto.randomUUID(); pendingId.value = taskId; notice.value = `生成任务：${taskId}`;
  try {
    const result = await ai.generateVideo(request, signal, { taskId, nodeId });
    pendingId.value = ""; await showOutput(result[0]); notice.value = "生成完成，原视频未改动。";
  } catch (error) { if ((error as { mediaTaskRejected?: boolean }).mediaTaskRejected) pendingId.value = ""; throw error; }
}
async function recover() {
  const id = pendingId.value;
  const [row] = await http<TaskRow[]>({ method: "POST", url: "/api/ai/media/tasks/status", data: { directory, taskIds: [id] }, signal });
  if (["failed", "cancelled"].includes(row?.state ?? "")) { pendingId.value = ""; throw new Error(row?.result?.message || "原任务已结束"); }
  const results = await ai.resumeMedia(directory, id, signal);
  pendingId.value = ""; await showOutput(results[0]); notice.value = "已取回原任务成片。";
}
</script>

<style scoped lang="scss">
.facePanel {
  margin: 12px 0;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--el-bg-color);

  summary { display: flex; align-items: center; gap: 9px; min-height: 42px; padding: 0 14px; cursor: pointer; font-size: 14px; font-weight: 600; list-style-position: inside; }
  summary small { color: var(--el-text-color-secondary); font-size: 12px; font-weight: 400; }
  summary:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
  .faceContent { padding: 0 16px 16px; }
  .faceIntro { max-width: 900px; margin: 0 0 16px; color: var(--el-text-color-secondary); font-size: 13px; line-height: 1.7; }
  fieldset { display: grid; gap: 16px; min-width: 0; margin: 0; padding: 0; border: 0; }
  .modelFields { display: grid; grid-template-columns: minmax(220px, 2fr) repeat(2, minmax(130px, 1fr)); gap: 12px; max-width: 900px; }
  .controlField { display: grid; gap: 6px; min-width: 0; color: var(--el-text-color-regular); font-size: 13px; }
  .modelNotice { grid-column: 1 / -1; margin: 0; color: var(--el-color-warning); font-size: 13px; }
  .consentField { display: flex; align-items: flex-start; gap: 9px; max-width: 900px; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
  .consentField input { flex: 0 0 auto; margin: 3px 0 0; accent-color: var(--el-color-primary); }
  .peopleSection { display: grid; gap: 10px; }
  .peopleHeading { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .peopleHeading h3 { margin: 0; font-size: 14px; font-weight: 600; }
  .peopleHeading p { margin: 4px 0 0; color: var(--el-text-color-secondary); font-size: 12px; }
  .faceRow { display: grid; grid-template-columns: minmax(220px, 1fr) minmax(220px, 1fr); gap: 12px 16px; padding: 12px; border: 1px solid var(--el-border-color-lighter); border-radius: 5px; }
  .personHeading { display: flex; grid-column: 1 / -1; align-items: center; justify-content: space-between; min-height: 24px; font-size: 13px; }
  .filePicker { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-height: 32px; }
  .filePicker input { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .filePicker > span { padding: 6px 10px; border: 1px solid var(--el-border-color); border-radius: 4px; color: var(--el-text-color-regular); cursor: pointer; }
  .filePicker:focus-within > span { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
  .filePicker small { max-width: 100%; color: var(--el-text-color-secondary); overflow-wrap: anywhere; }
  .instructionsField { max-width: 900px; }
  .submitRow { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .submitRow > span, .outputPath { color: var(--el-text-color-secondary); font-size: 12px; overflow-wrap: anywhere; }
  .faceError { color: var(--el-color-danger); font-size: 13px; overflow-wrap: anywhere; }
  .facePreview { display: block; width: min(100%, 720px); max-height: 360px; margin-top: 12px; background: var(--el-fill-color-light); }

  @media (max-width: 680px) {
    .modelFields, .faceRow { grid-template-columns: minmax(0, 1fr); }
    .personHeading { grid-column: auto; }
    .peopleHeading { align-items: flex-start; }
  }
}
</style>
