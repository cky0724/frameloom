<template>
  <main class="rechargePage">
    <beamBackdrop />
    <div class="rechargeContent">
      <header class="pageHeading">
        <span class="walletIcon"><icon-wallet :size="24" aria-hidden="true" /></span>
        <h1 ref="heading" tabindex="-1">{{ translate("余额充值") }}</h1>
      </header>
      <div v-if="balanceError" class="balanceError">
        <el-alert :title="balanceError" type="error" :closable="false" showIcon />
        <el-button :loading="balanceLoading" @click="loadBalance">{{ translate("重试") }}</el-button>
      </div>
      <rechargePanel v-if="wallet?.rechargeAvailable" v-model:creating="creating" :request="http" apiBase="/api/multiTenant/recharge"
        :userId="userId" :availableBalance="availableBalance" :simulated="wallet.rechargeSimulated"
        :reconcile="wallet.rechargeReconcile" @paid="loadBalance" />
      <el-alert v-else-if="wallet" :title="translate('在线充值尚未配置')" type="warning" :closable="false" showIcon />
      <el-skeleton v-else-if="balanceLoading" :rows="4" animated :aria-label="translate('正在加载…')" aria-busy="true" />
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import { IconWallet } from "@tabler/icons-vue";
import { translate } from "@toonflow/i18n/vue";
import type { RechargeAvailability } from "@toonflow/payment/config";
import rechargePanel from "@toonflow/payment/panel";
import http from "@/lib/http";
import beamBackdrop from "@/components/beamBackdrop.vue";
import { currentUser } from "@/stores/multiTenant";

const userId = currentUser.value?.id;
type RechargeWallet = RechargeAvailability & { wallets: { currency: string; available: string }[] };
const lifetime = new AbortController();
const heading = ref<HTMLElement>();
const creating = ref(false);
const balanceLoading = ref(false);
const balanceError = ref("");
const wallet = ref<RechargeWallet>();
const availableBalance = computed(() => balanceLoading.value || balanceError.value ? undefined : wallet.value?.wallets.find(entry => entry.currency === "CNY")?.available);

async function loadBalance() {
  if (balanceLoading.value) return;
  balanceLoading.value = true;
  balanceError.value = "";
  try {
    const result = await http<RechargeWallet>({ method: "GET", url: "/api/multiTenant/user/balance", signal: lifetime.signal });
    if (!lifetime.signal.aborted && currentUser.value?.id === userId) wallet.value = result;
  } catch (cause) {
    if (!lifetime.signal.aborted && currentUser.value?.id === userId) {
      balanceError.value = cause instanceof Error ? cause.message : translate("读取余额失败，请重试");
    }
  } finally {
    balanceLoading.value = false;
  }
}

onMounted(() => {
  heading.value?.focus({ preventScroll: true });
  void loadBalance();
});
onBeforeRouteLeave(() => !creating.value);
onBeforeUnmount(() => lifetime.abort());
</script>

<style lang="scss" scoped>
.rechargePage {
  position: relative;
  min-height: 100%;
  // ACT: 光束背景保持绝对定位铺底，其余子元素才提升层级，避免背景占位挤走内容。
  > *:not(.beamBackdrop) { position: relative; }
}

.rechargeContent {
  max-width: 960px;
  margin-inline: auto;
  padding: clamp(26px, 5vw, 56px) clamp(14px, 4vw, 40px) 56px;

  .pageHeading {
    display: flex;
    align-items: center;
    gap: 15px;
    padding-bottom: 24px;
    margin-bottom: 28px;
    border-bottom: 1px solid color-mix(in srgb, var(--el-color-primary) 20%, var(--el-border-color-lighter));

    .walletIcon {
      display: grid;
      place-items: center;
      flex: 0 0 50px;
      height: 50px;
      border: 1px solid color-mix(in srgb, var(--el-color-primary) 35%, transparent);
      border-radius: 15px;
      background: linear-gradient(145deg,
        color-mix(in srgb, var(--el-color-primary) 25%, var(--el-bg-color-overlay)),
        color-mix(in srgb, var(--el-color-primary) 8%, var(--el-bg-color))
      );
      color: var(--el-color-primary);
      box-shadow: 0 8px 28px color-mix(in srgb, var(--el-color-primary) 16%, transparent), inset 0 1px color-mix(in srgb, #fff 10%, transparent);
    }
    h1 { min-width: 0; margin: 0; font-size: clamp(25px, 4vw, 32px); line-height: 1.2; letter-spacing: -0.04em; overflow-wrap: anywhere; }
    h1:focus:not(:focus-visible) { outline: none; }
  }
  .balanceError { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 16px; }
  .balanceError .el-alert { flex: 1 1 200px; }
}
</style>
