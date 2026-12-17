<template>
  <div class="about">
    <div class="brand">
      <img class="brandLogo" :src="logoUrl" alt="FrameLoom" />
      <div class="brandInfo">
        <h3>FrameLoom</h3>
        <div class="brandMeta">
          <span v-if="appVersion">v{{ appVersion }}</span>
        </div>
      </div>
    </div>
    <p class="serviceNotice">独立部署的 FrameLoom 漫剧创作平台。</p>
  </div>
</template>

<script setup lang="ts">
import logoUrl from "@toonflow/assets/logo.svg";

const appVersion = import.meta.env.appVersion;

</script>

<style lang="scss" scoped>
.about {
  display: flex;
  flex-direction: column;
  gap: 16px;

  .brand {
    display: flex;
    align-items: center;
    gap: 14px;

    .brandLogo {
      width: 48px;
      height: 48px;
      object-fit: contain;
    }

    .brandInfo {
      min-width: 0;

      h3 {
        margin: 0 0 6px;
        color: var(--el-text-color-primary);
        font-size: 18px;
        font-weight: 600;
      }

      .brandMeta {
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }
    }
  }

  .serviceNotice {
    margin: 0;
    color: var(--el-text-color-secondary);
    font-size: 13px;
    line-height: 1.6;
  }
}
</style>
