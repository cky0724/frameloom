<template>
  <div v-if="storage" class="storageNotice" role="note">
    <div class="storageUsage">
      <span>{{ t`已用 ${formatBytes(storage.usedBytes)}` }}<template v-if="storage.quotaBytes"> / {{ formatBytes(storage.quotaBytes) }}</template> · COS</span>
      <span>{{ t`保存 ${storage.retentionDays} 天` }}</span>
    </div>
    <el-progress v-if="storage.quotaBytes" :percentage="Math.min(100, storage.usedBytes / storage.quotaBytes * 100)" :showText="false" :status="storage.usedBytes >= storage.quotaBytes ? 'exception' : undefined" :strokeWidth="5" />
    <p>{{ t`素材上传满 ${storage.retentionDays} 天后自动删除。需要长期保留的素材，请及时下载并保存在自己的本机；未保存到本机的素材到期将被删除。` }}</p>
    <p v-if="!storage.automaticDeletion" class="policyPending">{{ t`COS 自动清理规则尚未启用，请联系管理员完成配置。` }}</p>
  </div>
</template>

<script setup lang="ts">
import { t } from "@toonflow/i18n/vue";

defineProps<{ storage?: { usedBytes: number; quotaBytes: number | null; retentionDays: number; automaticDeletion: boolean } }>();

function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
</script>

<style lang="scss" scoped>
.storageNotice {
  flex-shrink: 0;
  padding: 10px 12px;
  color: var(--el-text-color-regular);
  background: var(--el-fill-color-light);
  font-size: var(--el-font-size-small);
  line-height: 1.6;

  .storageUsage { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
  p { margin: 6px 0 0; }
  .policyPending { color: var(--el-color-warning); }
}
</style>
