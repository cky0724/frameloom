<template>
  <div class="userWeb" :class="{ withArt: !!$slots.art }">
    <div class="authContent">
      <header class="authHeader">
        <div class="brand">
          <img v-if="logoUrl" class="brandLogo" :src="logoUrl" alt="FrameLoom" />
          <span class="brandName">FrameLoom</span>
        </div>
      </header>
      <main class="authMain">
        <section class="authPanel" aria-labelledby="authTitle">
          <header class="panelHeader">
            <h1 id="authTitle">{{ mode === "login" ? translate("登录") : mode === "register" ? translate("注册") : translate("重置密码") }}</h1>
          </header>
          <el-form class="authForm" labelPosition="top" hideRequiredAsterisk :disabled="busy" :aria-busy="busy" @submit.prevent="submit">
            <el-form-item :label="mode === 'login' ? translate('邮箱或旧账号') : translate('邮箱')" for="userAccount" :error="userNameError" required>
              <el-input id="userAccount" ref="userNameInput" v-model="userName" name="username" :type="mode === 'login' ? 'text' : 'email'" :autocomplete="mode === 'login' ? 'username' : 'email'" aria-required="true" :maxlength="254" />
            </el-form-item>
            <el-form-item v-if="mode !== 'login'" :label="translate('邮箱验证码')" for="userCode" required>
              <div class="codeRow">
                <el-input id="userCode" v-model="code" inputmode="numeric" autocomplete="one-time-code" :maxlength="8" aria-required="true" />
                <el-button :disabled="busy" :loading="sendingCode" @click="sendCode">{{ translate("发送验证码") }}</el-button>
              </div>
            </el-form-item>
            <el-form-item v-if="mode !== 'login'" :label="mode === 'reset' ? translate('新密码') : translate('密码')" for="userPassword" :error="passwordError" required>
              <el-input id="userPassword" ref="passwordInput" v-model="password" name="password" type="password" showPassword aria-required="true" autocomplete="new-password" :minlength="8" :maxlength="128" />
            </el-form-item>
            <el-form-item v-else :label="translate('密码')" for="userPassword" :error="passwordError" required>
              <el-input id="userPassword" ref="passwordInput" v-model="password" name="password" type="password" showPassword aria-required="true" autocomplete="current-password" :minlength="8" :maxlength="128" />
            </el-form-item>
            <el-form-item v-if="mode !== 'login'" :label="translate('确认密码')" for="userPasswordConfirm" :error="confirmationError" required>
              <el-input id="userPasswordConfirm" ref="confirmationInput" v-model="passwordConfirm" type="password" showPassword autocomplete="new-password" aria-required="true" :minlength="8" :maxlength="128" />
            </el-form-item>
            <el-alert v-if="requestError" class="requestError" :title="requestError" :type="noticeSuccess ? 'success' : 'error'" :closable="false" showIcon />
            <el-button class="submitButton" type="primary" nativeType="submit" :loading="busy" :disabled="busy">{{ mode === "login" ? translate("登录") : mode === "register" ? translate("注册") : translate("重置密码") }}</el-button>
          </el-form>
          <footer class="accountSwitch">
            <el-button v-if="mode === 'login'" class="modeButton" link type="primary" :disabled="busy" @click="setMode('reset')">{{ translate("忘记密码") }}</el-button>
            <el-button v-if="registrationEnabled && mode !== 'reset'" class="modeButton" link type="primary" :disabled="busy" @click="switchMode">{{ mode === "login" ? translate("注册账号") : translate("返回登录") }}</el-button>
            <el-button v-if="mode === 'reset'" class="modeButton" link type="primary" :disabled="busy" @click="setMode('login')">{{ translate("返回登录") }}</el-button>
          </footer>
        </section>
      </main>
    </div>
    <aside v-if="$slots.art" class="artPanel" aria-hidden="true">
      <slot name="art" />
      <div class="artBrand">
        <img v-if="logoUrl" class="artLogo" :src="logoUrl" alt="" />
        <span>FrameLoom</span>
      </div>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { translate } from "@toonflow/i18n/vue";
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, type InputInstance } from "element-plus";
import type { UserIdentity, UserRequest } from "./types";
import "element-plus/es/components/alert/style/css";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/form/style/css";
import "element-plus/es/components/form-item/style/css";
import "element-plus/es/components/input/style/css";

const props = defineProps<{ request: UserRequest; logoUrl?: string; registrationEnabled: boolean }>();
const emit = defineEmits<{ authenticated: [user: UserIdentity] }>();
const mode = ref<"login" | "register" | "reset">("login");
const userName = ref("");
const password = ref("");
const passwordConfirm = ref("");
const code = ref("");
const busy = ref(false);
const sendingCode = ref(false);
const userNameError = ref("");
const passwordError = ref("");
const confirmationError = ref("");
const requestError = ref("");
const noticeSuccess = ref(false);
const userNameInput = ref<InputInstance>();
const passwordInput = ref<InputInstance>();
const confirmationInput = ref<InputInstance>();
const controller = new AbortController();

watch([userName, password, passwordConfirm, code], () => {
  userNameError.value = "";
  passwordError.value = "";
  confirmationError.value = "";
  requestError.value = "";
  noticeSuccess.value = false;
});

async function switchMode() {
  if (busy.value || !props.registrationEnabled) return;
  setMode(mode.value === "login" ? "register" : "login");
  await nextTick();
  userNameInput.value?.focus();
}

function setMode(value: "login" | "register" | "reset") {
  mode.value = value;
  password.value = "";
  passwordConfirm.value = "";
  code.value = "";
  userNameError.value = "";
  passwordError.value = "";
  confirmationError.value = "";
  requestError.value = "";
  noticeSuccess.value = false;
}

async function sendCode() {
  if (busy.value || sendingCode.value) return;
  const email = userName.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    userNameError.value = translate("请输入有效邮箱地址");
    userNameInput.value?.focus();
    return;
  }
  sendingCode.value = true;
  requestError.value = "";
  try {
    await props.request({ method: "POST", url: "/api/multiTenant/user/emailCode", data: { email, purpose: mode.value === "register" ? "register" : "reset" }, signal: controller.signal });
    requestError.value = translate("如果该邮箱可以接收验证码，邮件已发送");
    noticeSuccess.value = true;
  } catch (cause) {
    if (!controller.signal.aborted) requestError.value = cause instanceof Error ? cause.message : translate("验证码发送失败，请重试");
  } finally { sendingCode.value = false; }
}

async function submit() {
  if (busy.value) return;
  if (mode.value === "register" && !props.registrationEnabled) return;
  const name = userName.value.trim();
  if (!name || name.length > 254) {
    userNameError.value = translate(mode.value === "login" ? "请输入有效邮箱或旧账号" : "请输入有效邮箱地址");
    userNameInput.value?.focus();
    return;
  }
  if ((mode.value !== "login" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name)) || /[\s\u0000-\u001f\u007f]/.test(name)) {
    userNameError.value = translate("账号不能包含空白或控制字符");
    userNameInput.value?.focus();
    return;
  }
  if (password.value.length < 8 || password.value.length > 128) {
    passwordError.value = translate("密码长度应为 8 到 128 个字符");
    passwordInput.value?.focus();
    return;
  }
  if (mode.value !== "login" && password.value !== passwordConfirm.value) {
    confirmationError.value = translate("两次输入的密码不一致");
    confirmationInput.value?.focus();
    return;
  }
  busy.value = true;
  requestError.value = "";
  noticeSuccess.value = false;
  try {
    if (mode.value === "login") {
      const result = await props.request<{ user: UserIdentity }>({ method: "POST", url: "/api/multiTenant/user/login", data: { userName: name, password: password.value }, signal: controller.signal });
      password.value = "";
      emit("authenticated", result.user);
    } else {
      if (!/^\d{8}$/.test(code.value)) throw new Error(translate("请输入 8 位邮箱验证码"));
      if (mode.value === "register") {
        const result = await props.request<{ user: UserIdentity }>({ method: "POST", url: "/api/multiTenant/user/register", data: { email: name, password: password.value, code: code.value }, signal: controller.signal });
        emit("authenticated", result.user);
      } else {
        await props.request({ method: "POST", url: "/api/multiTenant/user/passwordReset", data: { email: name, password: password.value, code: code.value }, signal: controller.signal });
        setMode("login");
        requestError.value = translate("密码已重置，请使用新密码登录");
        noticeSuccess.value = true;
      }
      password.value = "";
      passwordConfirm.value = "";
      code.value = "";
    }
  } catch (cause) {
    if (!controller.signal.aborted) requestError.value = cause instanceof Error ? cause.message : translate("账号操作失败，请重试");
  } finally { busy.value = false; }
}

onBeforeUnmount(() => {
  controller.abort();
  password.value = "";
  passwordConfirm.value = "";
  code.value = "";
});
</script>

<style lang="scss" scoped>
.userWeb {
  // ACT: 登录页固定暗房配色，不跟随系统主题，避免与右侧纯黑着色器割裂。
  --el-bg-color: #0b0b0c;
  --el-bg-color-page: #0b0b0c;
  --el-bg-color-overlay: #131315;
  --el-text-color-primary: #f2f0ea;
  --el-text-color-regular: rgba(242, 240, 234, 0.72);
  --el-text-color-secondary: rgba(242, 240, 234, 0.56);
  --el-text-color-placeholder: rgba(242, 240, 234, 0.36);
  --el-text-color-disabled: rgba(242, 240, 234, 0.28);
  --el-border-color: rgba(255, 255, 255, 0.14);
  --el-border-color-light: rgba(255, 255, 255, 0.1);
  --el-border-color-lighter: rgba(255, 255, 255, 0.08);
  --el-border-color-extra-light: rgba(255, 255, 255, 0.05);
  --el-fill-color: #1a1a1d;
  --el-fill-color-light: #161618;
  --el-fill-color-lighter: #131315;
  --el-fill-color-blank: #131315;
  --el-disabled-bg-color: #161618;
  --el-disabled-text-color: rgba(242, 240, 234, 0.28);
  --el-disabled-border-color: rgba(255, 255, 255, 0.06);
  --el-color-primary: #ffb454;
  --el-color-primary-light-3: color-mix(in srgb, #ffb454 70%, #141414);
  --el-color-primary-light-5: color-mix(in srgb, #ffb454 50%, #141414);
  --el-color-primary-light-7: color-mix(in srgb, #ffb454 30%, #141414);
  --el-color-primary-light-8: color-mix(in srgb, #ffb454 20%, #141414);
  --el-color-primary-light-9: color-mix(in srgb, #ffb454 10%, #141414);
  --el-color-primary-dark-2: color-mix(in srgb, #ffb454 80%, #fff);
  --el-color-error: #ff6b6b;
  --el-color-error-light-9: #2a1414;
  --el-color-success: #5fd38d;
  --el-color-success-light-9: #12261a;
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-height: 100svh;
  padding: 8px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font-family: var(--el-font-family), "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;

  &.withArt .authContent { width: 50%; }

  .authContent {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;

    .authHeader {
      display: flex;
      align-items: center;
      padding: 28px clamp(24px, 4.4vw, 64px);

      .brand {
        display: flex;
        align-items: center;
        gap: 10px;

        .brandLogo { width: 30px; height: 30px; object-fit: contain; filter: invert(1); }
        .brandName { font-size: 20px; font-weight: 600; line-height: 1.4; letter-spacing: -0.5px; }
      }
    }

    .authMain {
      display: flex;
      flex: 1;
      align-items: center;
      justify-content: center;
      min-width: 0;
      padding: 40px clamp(24px, 4.4vw, 64px) 112px;

      .authPanel {
        width: 100%;
        max-width: 380px;
        min-width: 0;

        .panelHeader {
          margin-bottom: 32px;

          h1 { margin: 0; font-size: 32px; font-weight: 650; line-height: 1.35; letter-spacing: -0.6px; overflow-wrap: anywhere; }
        }

        .authForm {
          width: 100%;

          :deep(.el-form-item) { margin-bottom: 24px; }
          :deep(.el-form-item__label) { height: auto; padding-bottom: 8px; color: var(--el-text-color-regular); font-weight: 500; line-height: 1.5; }
          :deep(.el-input__wrapper) { min-height: 46px; padding: 1px 14px; }
          :deep(.el-input__inner) { height: 44px; line-height: 44px; }
          :deep(.el-form-item__error) { position: static; padding-top: 6px; line-height: 1.5; overflow-wrap: anywhere; }

          .codeRow { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; width: 100%; }
          .codeRow .el-button { min-height: 46px; margin-left: 0; padding: 8px 12px; white-space: normal; }

          .requestError {
            align-items: flex-start;
            margin-bottom: 20px;

            :deep(.el-alert__title) { line-height: 1.5; overflow-wrap: anywhere; }
          }

          .submitButton {
            width: 100%;
            min-height: 46px;
            margin-left: 0;
            font-weight: 600;
          }
        }

        .accountSwitch {
          margin-top: 24px;
          text-align: center;

          .modeButton { min-height: 44px; margin-left: 0; padding: 10px 16px; white-space: normal; }
        }
      }
    }
  }

  .artPanel {
    position: absolute;
    inset: 8px;
    z-index: 0;
    overflow: hidden;
    border-radius: var(--ui-radius-large, 12px);
    pointer-events: none;

    .artBrand {
      position: absolute;
      top: 0;
      right: 0;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 28px;
      color: #fff;
      font-size: 30px;
      font-weight: 600;
      letter-spacing: 0.4px;

      .artLogo { width: 44px; height: 44px; object-fit: contain; filter: brightness(0) invert(1); }
    }
  }

  @media (max-width: 800px) {
    &.withArt .authContent { width: 100%; }
    .artPanel { display: none; }

    .authContent {
      .authHeader { padding: 24px; }
      .authMain { padding: 32px 24px 96px; }
    }
  }
}
</style>
