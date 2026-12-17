<template>
    <form ref="rechargeForm" class="rechargeForm" :aria-busy="rechargePending" @submit.prevent="startRecharge">
      <el-alert v-if="simulated" class="rechargeNotice" :title="translate('本地模拟，不会扣款')" type="info" :closable="false" showIcon />
      <div class="rechargeLayout">
        <div class="rechargeMain">
          <template v-if="!rechargeCheckout">
            <fieldset :disabled="rechargePending">
              <legend>{{ translate("充值金额（人民币，10 至 200 元）") }}</legend>
              <div class="amountGrid">
                <label v-for="amount in presetAmounts" :key="amount" class="choiceCard" :class="{ selectedChoice: amountOption === amount }">
                  <input v-model="amountOption" type="radio" :name="amountInputId" :value="amount" />
                  <span class="presetAmount"><span>¥</span>{{ amount }}</span>
                </label>
              </div>
              <label class="choiceCard customChoice" :class="{ selectedChoice: amountOption === 'custom' }">
                <input v-model="amountOption" type="radio" :name="amountInputId" value="custom" />
                <span>{{ translate("自定义") }}</span>
              </label>
              <label v-if="amountOption === 'custom'" class="customAmount">
                <span aria-hidden="true">¥</span>
                <input v-model.trim="customAmount" :aria-label="translate('充值金额（人民币，10 至 200 元）')" type="text" inputmode="decimal" maxlength="6" />
              </label>
            </fieldset>
            <fieldset :disabled="rechargePending">
              <legend>{{ translate("支付方式") }}</legend>
              <div class="paymentGrid">
                <label v-for="method in paymentMethods" :key="method.id" class="choiceCard paymentChoice" :class="{ selectedChoice: rechargeChannel === method.id }">
                  <input v-model="rechargeChannel" type="radio" :name="channelInputId" :value="method.id" />
                  <span class="paymentIcon" :class="method.id"><component :is="method.icon" :size="22" aria-hidden="true" /></span>
                  <span>{{ method.label() }}</span>
                </label>
              </div>
            </fieldset>
          </template>
          <div v-else ref="checkoutPanel" class="checkoutPanel" tabindex="-1">
            <div v-if="rechargePaid" class="checkoutIcon paidIcon"><icon-circle-check :size="30" aria-hidden="true" /></div>
            <div v-else-if="rechargeCheckout.qrImage || rechargeCheckout.qrCode" class="qrFrame">
              <img v-if="rechargeCheckout.qrImage" :src="rechargeCheckout.qrImage" :alt="translate('支付二维码')" referrerpolicy="no-referrer" />
              <q-r-code v-else-if="rechargeCheckout.qrCode" :value="rechargeCheckout.qrCode" :size="176" type="svg" bgColor="#ffffff" color="#18181b" :aria-label="translate('支付二维码')" />
            </div>
            <div v-else class="checkoutIcon"><component :is="paymentMethod.icon" :size="30" aria-hidden="true" /></div>
            <h2><span role="status">{{ rechargePaid ? translate("充值已到账") : translate("等待支付") }}</span></h2>
            <p>{{ paymentMethod.label() }}</p>
            <el-button v-if="!rechargePaid && reconcile" text :disabled="rechargeChecking" @click="returnToAmounts">
              <icon-arrow-left :size="16" aria-hidden="true" />{{ translate("返回") }}
            </el-button>
          </div>
        </div>
        <aside class="rechargeSummary">
          <div class="walletBalance">
            <span>{{ translate("可用余额") }} <small>CNY</small></span>
            <strong>{{ formatYuan(availableBalance) }}</strong>
          </div>
          <div class="orderSummary">
            <div>{{ rechargePaid ? translate("到账金额") : translate("应付金额") }}</div>
            <strong class="orderTotal">{{ formatYuan(rechargeCheckout?.amount ?? validAmount) }}</strong>
            <div v-if="rechargeCheckout" :title="rechargeCheckout.id">{{ translate("订单号") }} · {{ rechargeCheckout.id.slice(-6) }}</div>
            <div v-else>{{ paymentMethod.label() }}</div>
          </div>
          <el-button v-if="!rechargeCheckout" class="rechargeAction" type="primary" nativeType="submit" :loading="rechargePending">
            {{ translate("确认充值") }}<icon-arrow-narrow-right v-if="!rechargePending" :size="19" aria-hidden="true" />
          </el-button>
          <el-button v-else-if="rechargePaid" class="rechargeAction" type="primary" @click="returnToAmounts">{{ translate("完成") }}</el-button>
          <template v-else>
            <el-button v-if="rechargeCheckout.payUrl && !simulated" class="rechargeAction" tag="a" type="primary" :href="rechargeCheckout.payUrl" target="_blank" rel="noopener noreferrer">
              {{ translate("打开支付页面") }}<icon-external-link :size="17" aria-hidden="true" />
            </el-button>
            <el-button class="rechargeAction" :loading="rechargeChecking" @click="checkRecharge">
              <icon-refresh v-if="!rechargeChecking" :size="16" aria-hidden="true" />{{ translate("刷新支付状态") }}
            </el-button>
          </template>
        </aside>
      </div>
      <el-alert v-if="rechargeError" class="rechargeError" :title="rechargeError" type="error" :closable="false" showIcon />
      <details v-if="!rechargeCheckout && reconcile && pendingRecharges.length" class="pendingRecharges">
        <summary><icon-clock :size="17" aria-hidden="true" />{{ translate("待确认订单") }} <span>{{ pendingRecharges.length }}</span><icon-chevron-right class="orderDisclosure" :size="17" aria-hidden="true" /></summary>
        <div class="pendingList">
          <button v-for="order in pendingRecharges" :key="order.id" class="pendingOrder" type="button" :disabled="rechargePending" @click="rechargeCheckout = order; rechargeError = ''">
            <span>{{ order.channel === 'wxpay' ? translate("微信支付") : translate("支付宝") }} <small>· {{ order.id.slice(-6) }}</small></span>
            <strong>{{ formatYuan(order.amount) }}</strong><icon-chevron-right :size="16" aria-hidden="true" />
          </button>
        </div>
      </details>
    </form>
</template>

<script setup lang="ts">
import { translate } from "@toonflow/i18n/vue";
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { ElAlert, ElButton } from "element-plus";
import { IconArrowLeft, IconArrowNarrowRight, IconBrandAlipay, IconBrandWechat, IconChevronRight, IconCircleCheck, IconClock, IconExternalLink, IconRefresh } from "@tabler/icons-vue";
import { QRCode } from "tdesign-vue-next";
import { rechargeInputSchema } from "./config";
import type { RechargeCheckout, RechargeInput, RechargeRequest } from "./config";
import "element-plus/es/components/alert/style/css";
import "element-plus/es/components/button/style/css";

const props = defineProps<{ request: RechargeRequest; apiBase: string; userId?: string; availableBalance?: string; simulated?: boolean; reconcile?: boolean }>();
const emit = defineEmits<{ paid: [] }>();
type PendingRecharge = RechargeCheckout & { channel: RechargeInput["channel"] };
const rechargePending = defineModel<boolean>("creating", { required: true });
const presetAmounts = ["10", "50", "100", "200"];
const paymentMethods = [
  { id: "alipay", icon: IconBrandAlipay, label: () => translate("支付宝") },
  { id: "wxpay", icon: IconBrandWechat, label: () => translate("微信支付") },
] as const;
const amountInputId = useId();
const channelInputId = useId();
const amountOption = ref("10");
const customAmount = ref("");
const rechargeChannel = ref<RechargeInput["channel"]>("alipay");
const rechargeCheckout = ref<PendingRecharge>();
const rechargeForm = ref<HTMLFormElement>();
const checkoutPanel = ref<HTMLElement>();
const pendingRecharges = ref<PendingRecharge[]>(savedRecharges() ?? []);
const rechargePaid = ref(false);
const rechargeChecking = ref(false);
const rechargeError = ref("");
const paymentMethod = computed(() => (rechargeCheckout.value?.channel ?? rechargeChannel.value) === "wxpay" ? paymentMethods[1] : paymentMethods[0]);
const rechargeInput = computed(() => rechargeInputSchema.safeParse({
  amount: amountOption.value === "custom" ? customAmount.value : amountOption.value,
  channel: rechargeChannel.value,
}));
const validAmount = computed(() => rechargeInput.value.data?.amount);
let rechargeRequest: AbortController | undefined;

function formatYuan(amount?: string) {
  if (amount === undefined) return "—";
  const [yuan, fraction = ""] = amount.split(".");
  return `¥${yuan}.${fraction.padEnd(2, "0")}`;
}

function savedRecharges(orders?: PendingRecharge[]) {
  if (!props.userId) return;
  const key = `frameLoom.pendingRecharges.${props.userId}`;
  try {
    if (orders) sessionStorage.setItem(key, JSON.stringify(orders));
    else return JSON.parse(sessionStorage.getItem(key) ?? "[]") as PendingRecharge[];
  } catch { /* 存储受限时，保留当前页面内的支付状态。 */ }
}

async function startRecharge() {
  if (rechargePending.value || rechargeCheckout.value) return;
  const input = rechargeInput.value;
  if (!input.success) { rechargeError.value = translate("单笔充值须为 10 至 200 元，最多两位小数"); return; }
  const request = new AbortController();
  rechargeRequest = request;
  rechargePending.value = true;
  rechargeError.value = "";
  try {
    const checkout = await props.request<RechargeCheckout>({ method: "POST", url: `${props.apiBase}/create`, data: input.data, signal: request.signal });
    if (!request.signal.aborted) {
      const order = { ...checkout, channel: input.data.channel };
      rechargeCheckout.value = order;
      if (props.reconcile) {
        pendingRecharges.value = [order, ...pendingRecharges.value];
        savedRecharges(pendingRecharges.value);
      }
    }
  } catch (cause) {
    if (!request.signal.aborted) rechargeError.value = cause instanceof Error ? cause.message : translate("创建充值订单失败");
  } finally {
    if (rechargeRequest === request) { rechargeRequest = undefined; rechargePending.value = false; }
  }
}

async function checkRecharge() {
  const checkout = rechargeCheckout.value;
  if (!checkout || rechargePaid.value || rechargeChecking.value) return;
  const request = new AbortController();
  rechargeRequest = request;
  rechargeChecking.value = true;
  try {
    const status = await props.request<{ paid: boolean }>(props.reconcile
      ? { method: "POST", url: `${props.apiBase}/reconcile`, data: { id: checkout.id }, signal: request.signal }
      : { method: "GET", url: `${props.apiBase}/status`, params: { id: checkout.id }, signal: request.signal });
    if (request.signal.aborted) return;
    rechargeError.value = "";
    if (status.paid) {
      rechargePaid.value = true;
      pendingRecharges.value = pendingRecharges.value.filter(order => order.id !== checkout.id);
      savedRecharges(pendingRecharges.value);
      emit("paid");
    }
  } catch (cause) {
    if (!request.signal.aborted) rechargeError.value = cause instanceof Error ? cause.message : translate("读取支付状态失败");
  } finally {
    if (rechargeRequest === request) { rechargeRequest = undefined; rechargeChecking.value = false; }
  }
}

async function returnToAmounts() {
  rechargeCheckout.value = undefined;
  rechargePaid.value = false;
  rechargeError.value = "";
  await nextTick();
  rechargeForm.value?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus();
}

watch([amountOption, customAmount, rechargeChannel], () => { rechargeError.value = ""; });
watch(rechargeCheckout, async checkout => {
  if (!checkout) return;
  await nextTick();
  checkoutPanel.value?.focus();
});

watch(() => !!rechargeCheckout.value && !rechargePaid.value, (poll, _, onCleanup) => {
  if (!poll) return;
  // ACT: 仅在充值页展示待支付订单时自动查询，五分钟后保留手动刷新。
  void checkRecharge();
  const timer = setInterval(() => { void checkRecharge(); }, props.reconcile ? 9000 : 3000);
  const stop = setTimeout(() => clearInterval(timer), 300000);
  onCleanup(() => { clearInterval(timer); clearTimeout(stop); });
});

onBeforeUnmount(() => rechargeRequest?.abort());
</script>

<style lang="scss" scoped>
.rechargeForm {
  container-type: inline-size;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  padding: clamp(18px, 3vw, 30px);
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 19%, var(--el-border-color-lighter));
  border-radius: 24px;
  background: linear-gradient(145deg,
    color-mix(in srgb, var(--el-bg-color-overlay) 91%, transparent),
    color-mix(in srgb, var(--el-bg-color) 82%, transparent)
  );
  box-shadow: 0 24px 80px rgb(0 0 0 / 22%), inset 0 1px color-mix(in srgb, #fff 8%, transparent);
  backdrop-filter: blur(16px) saturate(118%);

  &::before {
    position: absolute;
    z-index: 0;
    inset: 0 0 auto;
    height: min(320px, 72%);
    background: radial-gradient(ellipse at 82% 0%, color-mix(in srgb, var(--el-color-primary) 11%, transparent), transparent 68%);
    content: "";
    pointer-events: none;
  }

  > * { position: relative; z-index: 1; }
  .rechargeNotice, .rechargeError { border-radius: 12px; }
  .rechargeNotice { margin-bottom: 18px; }
  .rechargeError { margin-top: 18px; }

  .rechargeLayout {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(250px, 0.9fr);
    align-items: stretch;
    gap: clamp(20px, 3vw, 36px);

    .rechargeMain {
      min-width: 0;
      padding: 8px 0;

      fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
      fieldset + fieldset { margin-top: 28px; }
      legend { margin-bottom: 13px; padding: 0; color: var(--el-text-color-primary); font-size: 15px; font-weight: 600; letter-spacing: 0.01em; }
      .amountGrid, .paymentGrid { display: grid; gap: 10px; }
      .amountGrid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
      .paymentGrid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }

      .choiceCard {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-width: 0;
        min-height: 72px;
        padding: 12px;
        border: 1px solid var(--el-border-color-lighter);
        border-radius: 14px;
        background: color-mix(in srgb, var(--el-bg-color-overlay) 74%, transparent);
        color: var(--el-text-color-primary);
        cursor: pointer;
        overflow-wrap: anywhere;
        transition: border-color 160ms ease, background-color 160ms ease, box-shadow 160ms ease, transform 160ms ease;

        input[type="radio"] { position: absolute; width: 1px; height: 1px; opacity: 0; }
        &:hover { transform: translateY(-2px); border-color: color-mix(in srgb, var(--el-color-primary) 62%, var(--el-border-color)); }
        &:focus-within { outline: 2px solid var(--el-color-primary); outline-offset: 3px; }
        &.selectedChoice {
          border-color: color-mix(in srgb, var(--el-color-primary) 76%, var(--el-border-color));
          background: linear-gradient(145deg,
            color-mix(in srgb, var(--el-color-primary) 16%, var(--el-bg-color-overlay)),
            color-mix(in srgb, var(--el-color-primary) 6%, var(--el-bg-color-overlay))
          );
          box-shadow: 0 8px 24px color-mix(in srgb, var(--el-color-primary) 10%, transparent), inset 0 1px color-mix(in srgb, var(--el-color-primary) 18%, transparent);
        }
        &.selectedChoice::after {
          position: absolute;
          top: 11px;
          inset-inline-end: 12px;
          width: 6px;
          height: 10px;
          border: solid var(--el-color-primary);
          border-width: 0 2px 2px 0;
          content: "";
          opacity: 0.82;
          transform: rotate(45deg);
        }
        &:has(input:disabled) { cursor: not-allowed; opacity: 0.62; }
        .presetAmount { font-size: clamp(19px, 2.5vw, 23px); font-weight: 700; font-variant-numeric: tabular-nums; }
        .presetAmount span { margin-inline-end: 2px; font-size: 13px; }
      }
      .customChoice { justify-content: flex-start; min-height: 46px; margin-top: 10px; padding-inline: 16px; }
      .customAmount {
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: 300px;
        margin-top: 10px;
        padding: 0 12px;
        border: 1px solid var(--el-border-color-lighter);
        border-radius: 12px;
        background: color-mix(in srgb, var(--el-bg-color-overlay) 75%, transparent);
        color: var(--el-text-color-primary);
        transition: border-color 160ms ease, box-shadow 160ms ease;

        &:focus-within { border-color: var(--el-color-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-primary) 15%, transparent); }
        input { width: 100%; min-width: 0; height: 44px; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; }
      }
      .paymentChoice {
        justify-content: flex-start;
        min-height: 70px;
        padding-inline: 14px;
        font-size: 15px;
        font-weight: 600;

        .paymentIcon {
          display: grid;
          place-items: center;
          flex: 0 0 38px;
          height: 38px;
          border-radius: 11px;
          color: #fff;
          box-shadow: 0 5px 14px rgb(0 0 0 / 18%);

          &.alipay { background: #0868d7; }
          &.wxpay { background: #087c46; }
        }
      }
      .checkoutPanel {
        display: grid;
        justify-items: center;
        align-content: center;
        gap: 8px;
        min-height: 300px;
        padding: 20px;
        border: 1px solid var(--el-border-color-lighter);
        border-radius: 18px;
        background: radial-gradient(ellipse at 50% 0%, color-mix(in srgb, var(--el-color-primary) 8%, transparent), transparent 68%);
        text-align: center;

        .checkoutIcon { display: grid; place-items: center; width: 64px; height: 64px; border: 1px solid color-mix(in srgb, var(--el-color-primary) 26%, transparent); border-radius: 18px; background: var(--el-color-primary-light-9); color: var(--el-color-primary); }
        .paidIcon { border-color: color-mix(in srgb, var(--el-color-success) 28%, transparent); background: var(--el-color-success-light-9); color: var(--el-color-success); }
        .qrFrame {
          display: grid;
          place-items: center;
          max-width: 100%;
          padding: 12px;
          border: 1px solid rgb(255 255 255 / 72%);
          border-radius: 18px;
          background: #fff;
          box-shadow: 0 14px 40px rgb(0 0 0 / 22%);

          img { width: min(190px, 100%); max-width: 100%; aspect-ratio: 1; object-fit: contain; }
        }
        h2 { margin: 8px 0 0; color: var(--el-text-color-primary); font-size: 19px; }
        p { margin: 0; color: var(--el-text-color-secondary); }
        .el-button svg { margin-inline-end: 5px; }
      }
    }

    .rechargeSummary {
      min-width: 0;
      padding: 22px;
      border: 1px solid color-mix(in srgb, var(--el-color-primary) 25%, var(--el-border-color-lighter));
      border-radius: 18px;
      background: linear-gradient(155deg,
        color-mix(in srgb, var(--el-color-primary) 8%, var(--el-bg-color-overlay)),
        color-mix(in srgb, var(--el-bg-color-overlay) 94%, transparent) 44%,
        color-mix(in srgb, var(--el-bg-color) 88%, transparent)
      );
      box-shadow: 0 14px 40px rgb(0 0 0 / 15%), inset 0 1px color-mix(in srgb, #fff 7%, transparent);
      color: var(--el-text-color-regular);
      overflow-wrap: anywhere;

      .walletBalance {
        display: grid;
        gap: 7px;
        padding-bottom: 18px;
        border-bottom: 1px solid var(--el-border-color-lighter);

        > span { color: var(--el-text-color-secondary); font-size: 13px; }
        small { margin-inline-start: 3px; padding: 3px 7px; border: 1px solid var(--el-border-color-lighter); border-radius: 999px; font-size: 10px; }
        strong { color: var(--el-text-color-primary); font-size: 22px; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
      }
      .orderSummary {
        display: grid;
        gap: 5px;
        margin: 19px 0 21px;
        color: var(--el-text-color-secondary);
        font-size: 13px;

        .orderTotal { padding: 2px 0; color: var(--el-text-color-primary); font-size: clamp(32px, 4vw, 42px); font-weight: 700; line-height: 1.08; letter-spacing: -0.045em; font-variant-numeric: tabular-nums; }
      }
      .rechargeAction {
        width: 100%;
        height: auto;
        min-height: 48px;
        margin: 0;
        border-radius: 12px;
        font-size: 15px;
        font-weight: 650;
        white-space: normal;
        transition: transform 160ms ease, box-shadow 160ms ease;

        :deep(> span) { gap: 6px; justify-content: center; }
        svg { flex: none; }
        &:hover { transform: translateY(-1px); box-shadow: 0 9px 24px color-mix(in srgb, var(--el-color-primary) 24%, transparent); }
      }
      .rechargeAction + .rechargeAction { margin-top: 10px; }
    }
  }

  .pendingRecharges {
    margin-top: 24px;
    padding-top: 6px;
    border-top: 1px solid var(--el-border-color-lighter);

    summary {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 46px;
      color: var(--el-text-color-regular);
      list-style: none;
      cursor: pointer;
      transition: color 140ms ease;

      &::-webkit-details-marker { display: none; }
      &:hover { color: var(--el-color-primary); }
      span { color: var(--el-text-color-secondary); }
      .orderDisclosure { margin-inline-start: auto; }
    }
    &[open] .orderDisclosure { transform: rotate(90deg); }
    .pendingList { display: grid; gap: 8px; max-height: 148px; overflow-y: auto; }
    .pendingOrder {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 44px;
      padding: 6px 12px;
      border: 1px solid var(--el-border-color-lighter);
      border-radius: 10px;
      background: transparent;
      color: var(--el-text-color-regular);
      text-align: start;
      cursor: pointer;
      transition: background-color 140ms ease, border-color 140ms ease;

      &:hover { border-color: color-mix(in srgb, var(--el-color-primary) 38%, var(--el-border-color-lighter)); background: var(--el-fill-color-light); }
      &:disabled { cursor: not-allowed; }
      small { color: var(--el-text-color-secondary); }
      strong { margin-inline-start: auto; white-space: nowrap; }
    }
  }
}

@container (max-width: 540px) {
  .rechargeForm { padding: 18px; }
  .rechargeForm .rechargeLayout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
}

@container (max-width: 315px) {
  .rechargeForm .rechargeLayout .rechargeMain .amountGrid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (prefers-reduced-motion: reduce) {
  .rechargeForm .choiceCard,
  .rechargeForm .customAmount,
  .rechargeForm .rechargeAction,
  .rechargeForm .pendingRecharges summary,
  .rechargeForm .pendingOrder { transition: none; }
  .rechargeForm .choiceCard:hover,
  .rechargeForm .rechargeAction:hover { transform: none; }
}
</style>
