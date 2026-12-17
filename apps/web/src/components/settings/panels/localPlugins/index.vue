<template>
  <div class="localPlugins">
    <nav class="pluginTabs" aria-label="本地插件">
      <el-button v-for="(label, tab) in tabs" :key="tab" :type="activeTab === tab ? 'primary' : 'default'" @click="activeTab = tab">{{ label }}</el-button>
    </nav>
    <ffmpeg v-if="activeTab === 'ffmpeg'" :visible />
    <mcpServers v-else-if="activeTab === 'mcp'" :visible />
    <template v-else>
      <div class="pluginToolbar">
        <el-input v-model="searchQuery" placeholder="搜索插件" aria-label="搜索插件" clearable />
        <el-select v-model="selectedType" aria-label="插件类型">
          <el-option label="全部" value="all" />
          <el-option v-for="(category, type) in pluginTypes" :key="type" :label="category.label" :value="type" :disabled="type === 'agent' && !agentMarketEnabled" />
        </el-select>
        <el-checkbox v-model="hideBuiltin">隐藏内置插件</el-checkbox>
        <el-button :loading="installing" @click="pluginFileInput?.click()">安装插件</el-button>
        <input ref="pluginFileInput" type="file" accept=".umd.js,.tool.js,.zip,.md,.tar,.tar.gz,.tgz" hidden @change="installFile" />
      </div>
      <el-alert v-for="message in visibleLoadErrors" :key="message" :title="message" type="error" :closable="false" showIcon />
      <div class="pluginList" aria-label="已安装插件" :aria-busy="loading">
        <el-card v-for="plugin in visiblePlugins" :key="plugin.key" shadow="never">
          <div class="pluginHeader">
            <el-button text :disabled="!canViewPlugin(plugin)" @click="openPlugin(plugin)">{{ plugin.displayName }}</el-button>
            <el-tag size="small">{{ pluginTypes[plugin.type].label }}</el-tag>
            <el-tag v-if="plugin.builtin" size="small" type="info">内置</el-tag>
          </div>
          <p v-if="plugin.description">{{ plugin.description }}</p>
          <div class="pluginControls">
            <el-switch :modelValue="plugin.enabled !== false" :loading="pendingPlugins.has(plugin.key)" :disabled="loading || !canEditPlugin(plugin)" :aria-label="`启用 ${plugin.displayName}`" @change="updatePlugin(plugin, 'setEnabled', $event === true)" />
            <el-button size="small" :loading="exportingPlugins.has(plugin.key)" :disabled="loading || pendingPlugins.has(plugin.key)" @click="exportPlugin(plugin)">导出分享</el-button>
            <el-badge v-if="plugin.configRules?.length && canConfigurePlugin(plugin)" isDot :hidden="!hasMissingConfig(plugin)">
              <el-button size="small" :disabled="loading || pendingPlugins.has(plugin.key)" @click="selectedConfigPlugin = plugin; configVisible = true">配置</el-button>
            </el-badge>
            <el-popconfirm v-if="!plugin.builtin" :title="`确定卸载“${plugin.displayName}”吗？`" confirmButtonText="卸载" cancelButtonText="取消" @confirm="updatePlugin(plugin, 'uninstall')">
              <template #reference><el-button size="small" :disabled="loading || !canEditPlugin(plugin) || pendingPlugins.has(plugin.key) || exportingPlugins.has(plugin.key)">卸载</el-button></template>
            </el-popconfirm>
          </div>
        </el-card>
      </div>
      <p v-if="loading" role="status">正在加载插件…</p>
      <p v-else-if="!visiblePlugins.length && !visibleLoadErrors.length">暂无符合条件的已安装插件</p>
      <pluginConfigDialog v-if="selectedConfigPlugin" v-model="configVisible" :plugin="selectedConfigPlugin" :canManage="canConfigurePlugin(selectedConfigPlugin)" />
      <skillEditorDialog v-if="selectedSkill" :key="selectedSkill.key" :skill="selectedSkill" @saved="refreshInstalled" @closed="selectedSkill = undefined" />
      <agentEditorDialog v-if="selectedAgent" :key="selectedAgent.key" :agent="selectedAgent" :canManage="canManageAgents" @saved="refreshInstalled" @closed="selectedAgent = undefined" />
      <el-dialog v-if="selectedPlugin" v-model="detailsVisible" :title="selectedPlugin.displayName" width="min(800px, calc(100vw - 32px))" appendToBody @closed="selectedPlugin = undefined">
        <messageMarkdown v-if="selectedPlugin.readme" :content="selectedPlugin.readme" />
      </el-dialog>
    </template>
  </div>
</template>

<script setup lang="ts">
import { translate } from "@toonflow/i18n/vue";
import axios from "axios";
import { computed, defineAsyncComponent, markRaw, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { IconBox, IconBook, IconTool, IconFileText, IconSparkles2 } from "@tabler/icons-vue";
import { ElMessage } from "element-plus";
import saveFile from "@/lib/saveFile";
import pluginConfigDialog from "./pluginConfigDialog.vue";
import skillEditorDialog from "./skillEditorDialog.vue";
import agentEditorDialog from "./agentEditorDialog.vue";
import ffmpeg from "./ffmpeg.vue";
import mcpServers from "./mcpServers.vue";
import type { Plugin, PluginType } from "./types";
import { installPluginFile } from "../../installPluginFile";

const { visible = true } = defineProps<{ visible?: boolean }>();
const agentMarketEnabled = false;
const pluginTypes = {
  node: { label: "节点", path: "nodes", icon: IconBox, tagType: "primary" },
  ext: { label: "文件扩展", path: "ext", icon: IconFileText, tagType: "info" },
  skill: { label: "技能", path: "skills", icon: IconBook, tagType: "success" },
  tool: { label: "工具", path: "tools", icon: IconTool, tagType: "warning" },
  agent: { label: "Agent", path: agentMarketEnabled ? "agents" : null, icon: IconSparkles2, tagType: "danger" },
} as const;

const tabs = { installed: "已安装", mcp: "MCP", ffmpeg: "FFmpeg" } as const;
const activeTab = ref<keyof typeof tabs>("installed");
const installedPlugins = ref<Plugin[]>([]);
const loading = ref(false);
const loadErrors = ref<Partial<Record<PluginType, string>>>({});
const selectedType = ref<PluginType | "all">("all");
const searchQuery = ref("");
const hideBuiltin = ref(false);
const canManageTools = ref(false);
const canManageAgents = ref(false);
const pendingPlugins = ref(new Set<string>());
const exportingPlugins = ref(new Set<string>());
const installing = ref(false);
const pluginFileInput = ref<HTMLInputElement>();
const selectedConfigPlugin = ref<Plugin>();
const configVisible = ref(false);
const selectedPlugin = ref<Plugin>();
const selectedSkill = ref<Plugin>();
const selectedAgent = ref<Plugin>();
const detailsVisible = ref(false);
const refreshKey = ref(0);
const requestHeaders = { "x-toonflow-workspace": "1" };
const messageMarkdown = defineAsyncComponent(() => import("@/components/messageMarkdown.vue"));
const visibleLoadErrors = computed(() => Object.entries(loadErrors.value)
  .filter(([type]) => selectedType.value === "all" || type === selectedType.value).map(([, message]) => message));
const visiblePlugins = computed(() => installedPlugins.value.filter(plugin =>
  (!hideBuiltin.value || !plugin.builtin) && (selectedType.value === "all" || selectedType.value === plugin.type)
  && [plugin.name, plugin.displayName, plugin.description].some(value => value?.toLowerCase().includes(searchQuery.value.trim().toLowerCase()))));
function refreshInstalled() { refreshKey.value++; }
onMounted(() => window.addEventListener("toonflow:plugin-installed", refreshInstalled));
onBeforeUnmount(() => window.removeEventListener("toonflow:plugin-installed", refreshInstalled));
function errorMessage(error: unknown, fallback: string) {
  if (axios.isAxiosError(error)) return typeof error.response?.data?.message === "string" ? error.response.data.message : fallback;
  return error instanceof Error ? error.message : fallback;
}
function canViewPlugin(plugin: Plugin) {
  return activeTab.value === "installed" && (plugin.type === "skill" || (plugin.type === "agent" && plugin.kind === "local" && canManageAgents.value))
    ? !loading.value && !pendingPlugins.value.has(plugin.key)
    : !!plugin.readme?.trim();
}

function openPlugin(plugin: Plugin) {
  if (!canViewPlugin(plugin)) return;
  if (activeTab.value === "installed" && plugin.type === "agent" && plugin.kind === "local" && canManageAgents.value) {
    selectedAgent.value = plugin;
    return;
  }
  if (activeTab.value === "installed" && plugin.type === "skill") {
    selectedSkill.value = plugin;
    return;
  }
  selectedPlugin.value = plugin;
  detailsVisible.value = true;
}

function canConfigurePlugin(plugin: Plugin) {
  return plugin.type === "node" || plugin.type === "ext" ? plugin.canConfigure === true : plugin.type === "tool" && canManageTools.value;
}

function hasMissingConfig(plugin: Plugin) {
  if (!canConfigurePlugin(plugin)) return false;
  return (plugin.configRules ?? []).some((rule) => {
    const required = rule.required === true || (Array.isArray(rule.validate) && rule.validate.some((validation) =>
      validation && typeof validation === "object" && "required" in validation && validation.required === true));
    if (!required || typeof rule.field !== "string") return false;
    const config = plugin.config ?? {};
    const value = Object.hasOwn(config, rule.field) ? config[rule.field] : rule.value;
    return value == null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
  });
}


watch(
  () => [visible, activeTab.value, refreshKey.value],
  async (_value, _previous, onCleanup) => {
    if (!visible || activeTab.value !== "installed") return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    loading.value = true;
    loadErrors.value = {};
    canManageTools.value = false;
    canManageAgents.value = false;
    installedPlugins.value = [];
    const results = await Promise.all(
      (Object.keys(pluginTypes) as PluginType[]).map(async (type) => {
        const category = pluginTypes[type];
        if (!category.path) return [];
        try {
          const { data } = await axios.get(`/api/${category.path}/${type === "ext" ? "list" : "get"}`, {
            signal: controller.signal,
            headers: { ...requestHeaders, "Cache-Control": "no-cache" },
          });
          const items = type === "tool" ? data.data?.tools : type === "agent" ? data.data?.agents : data.data;
          if (data.code !== 200 || !Array.isArray(items) || items.some((item) => !item || typeof item.name !== "string"))
            throw new Error(`${category.label}列表格式错误`);
          if (controller.signal.aborted) return [];
          if (type === "tool") canManageTools.value = data.data.canManage === true;
          if (type === "agent") canManageAgents.value = data.data.canManage === true;
          return items.map((item) => ({
            ...item,
            type,
            key: `${type}:${item.name}`,
            displayName: item.displayName || item.name,
            configRules: markRaw(item.configRules ?? []),
          } as Plugin));
        } catch (error) {
          if (!controller.signal.aborted) loadErrors.value[type] = errorMessage(error, `加载${category.label}失败，请重新打开列表重试`);
          return [];
        }
      })
    );
    if (controller.signal.aborted) return;
    installedPlugins.value = results.flat().sort((left, right) => (right.installedAt ?? 0) - (left.installedAt ?? 0));
    loading.value = false;
  },
  { immediate: true }
);


function canEditPlugin(plugin: Plugin) {
  return (
    activeTab.value === "installed" &&
    (plugin.type === "node" || plugin.type === "skill" || (plugin.type === "ext" && plugin.canManage === true) || (plugin.type === "tool" && canManageTools.value) || (plugin.type === "agent" && canManageAgents.value))
  );
}


async function installFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || installing.value) return;
  installing.value = true;
  try {
    const type = /\.agent\.zip$/i.test(file.name)
      ? "agent"
      : /^ext-[a-z][a-zA-Z0-9]*\.umd\.js$/.test(file.name)
      ? "ext"
      : /\.umd\.js$/i.test(file.name)
      ? "node"
      : /\.tool\.js$/i.test(file.name)
      ? "tool"
      : /\.(zip|md|tar|tar\.gz|tgz)$/i.test(file.name)
      ? "skill"
      : undefined;
    if (!type) throw new Error("不支持这个安装文件。支持的格式：文件扩展 ext-*.umd.js；Agent .agent.zip；节点 .umd.js；工具 .tool.js；技能 .zip、.md、.tar、.tar.gz、.tgz。");
    if (type === "agent" && !agentMarketEnabled) throw new Error("Agent 功能处于测试阶段，暂未开放安装");
    await installPluginFile(type, file);
    ElMessage.success(`${pluginTypes[type].label}已安装`);
  } catch (error) {
    ElMessage.error(errorMessage(error, "安装插件失败，请重试"));
  } finally {
    installing.value = false;
  }
}

async function exportPlugin(plugin: Plugin) {
  if (
    activeTab.value !== "installed" ||
    (plugin.type === "agent" && (plugin.kind !== "local" || !canManageAgents.value)) ||
    exportingPlugins.value.has(plugin.key) ||
    pendingPlugins.value.has(plugin.key) ||
    loading.value ||
    (plugin.type === "tool" && !canManageTools.value) ||
    (plugin.type === "ext" && !plugin.canManage)
  )
    return;
  exportingPlugins.value.add(plugin.key);
  try {
    const fileName = `${plugin.name}.${plugin.type === "node" || plugin.type === "ext" ? "umd.js" : plugin.type === "tool" ? "tool.js" : plugin.type === "agent" ? "agent.zip" : "zip"}`;
    await saveFile(
      () =>
        axios
          .get<Blob>("/api/plugins/export", { params: { type: plugin.type, name: plugin.name }, responseType: "blob", headers: requestHeaders })
          .then(({ data }) => data),
      fileName
    );
  } catch (error) {
    let message = errorMessage(error, "导出插件失败，请重试");
    if (axios.isAxiosError(error) && error.response?.data instanceof Blob) {
      const data = await error.response.data
        .text()
        .then(JSON.parse)
        .catch(() => null);
      if (typeof data?.message === "string") message = data.message;
    }
    ElMessage.error(message);
  } finally {
    exportingPlugins.value.delete(plugin.key);
  }
}

async function updatePlugin(plugin: Plugin, action: "setEnabled" | "uninstall", enabled?: boolean) {
  if (
    !canEditPlugin(plugin) ||
    loading.value ||
    pendingPlugins.value.has(plugin.key) ||
    exportingPlugins.value.has(plugin.key) ||
    (action === "uninstall" && plugin.author === "Toonflow" && (plugin.type === "node" || plugin.type === "tool"))
  )
    return;
  pendingPlugins.value.add(plugin.key);
  const actionLabel = action === "uninstall" ? translate("卸载插件") : translate("更新插件状态");
  try {
    const url = `/api/${pluginTypes[plugin.type].path}/${action}`;
    const { data } =
      action === "uninstall"
        ? await axios.delete(url, { data: { name: plugin.name }, headers: requestHeaders })
        : await axios.put(url, { name: plugin.name, enabled }, { headers: requestHeaders });
    if (data.code !== 200) throw new Error(data.message || `${actionLabel}失败`);
    if (action === "uninstall") {
      installedPlugins.value = installedPlugins.value.filter((item) => item.key !== plugin.key);
      if (selectedSkill.value?.key === plugin.key) selectedSkill.value = undefined;
      if (selectedAgent.value?.key === plugin.key) selectedAgent.value = undefined;
      if (selectedConfigPlugin.value?.key === plugin.key) {
        configVisible.value = false;
        selectedConfigPlugin.value = undefined;
      }
      if (selectedPlugin.value?.key === plugin.key) {
        detailsVisible.value = false;
        selectedPlugin.value = undefined;
      }
      ElMessage.success("插件已卸载");
    } else plugin.enabled = enabled;
    if (plugin.type === "node")
      window.dispatchEvent(new CustomEvent("toonflow:plugin-installed", { detail: { type: plugin.type, name: plugin.name } }));
    if (plugin.type === "ext") window.dispatchEvent(new CustomEvent("toonflow:ext-updated", { detail: { name: plugin.name } }));
  } catch (error) {
    ElMessage.error(errorMessage(error, `${actionLabel}失败，请重试`));
  } finally {
    pendingPlugins.value.delete(plugin.key);
  }
}

</script>

<style lang="scss" scoped>
.localPlugins {
  .pluginTabs, .pluginToolbar, .pluginHeader, .pluginControls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin-bottom: 12px;
  }
  .pluginToolbar {
    > .el-input { flex: 1; min-width: 160px; }
    > .el-select { width: 120px; }
  }
  .pluginList {
    display: grid;
    gap: 12px;
    .pluginHeader { margin-bottom: 4px; }
    .pluginControls { margin-bottom: 0; }
    p { color: var(--el-text-color-secondary); overflow-wrap: anywhere; }
  }
}
</style>
