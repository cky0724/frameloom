import conf from "@/utils/conf";

export const localRechargeMode = process.env.TOONFLOW_ZPAY_LOCAL === "true";
export const localRechargeConfirmation = !localRechargeMode && process.env.TOONFLOW_ZPAY_LOCAL_CONFIRM === "true";
export const creationPort = localRechargeMode ? 10988 : 10888;

export function isEnabled() { return conf.get("settings", {}).multiTenantEnabled === true; }
