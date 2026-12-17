import { dirname } from "node:path";
import type { Request } from "express";
import { openDatabase } from "@toonflow/multi-tenant-db";
import type { AdminDatabase } from "@toonflow/multi-tenant-db";
import { createPayment } from "@toonflow/payment/server";
import { assertAppRequest } from "@/utils/mcp/control";
import conf from "@/utils/conf";
import { modelGateway } from "./gateway";
import { creationPort, isEnabled, localRechargeConfirmation, localRechargeMode } from "./mode";
import { requestIdentity } from "./runtime";

let databasePromise: Promise<AdminDatabase | undefined> | undefined;

async function loadStore() {
  databasePromise ??= openDatabase(dirname(conf.path)).catch(cause => { databasePromise = undefined; throw cause; });
  const db = await databasePromise;
  if (db) return db;
  databasePromise = undefined;
  throw Object.assign(new Error("充值数据源尚未配置"), { status: 503 });
}

const payment = createPayment({
  enabled: isEnabled,
  settings: () => ({ pid: process.env.TOONFLOW_ZPAY_PID, key: process.env.TOONFLOW_ZPAY_KEY, notifyOrigin: process.env.TOONFLOW_ZPAY_NOTIFY_ORIGIN }),
  notifyPath: "/api/multiTenant/recharge/notify",
  loopbackOrigin: `http://127.0.0.1:${creationPort}`,
  local: localRechargeMode,
  localConfirmation: localRechargeConfirmation,
  loadStore,
  credit: input => modelGateway.credit(input),
});

function requireUserId(req: Request) {
  assertAppRequest(req);
  const user = requestIdentity(req);
  if (!isEnabled() || !req.res?.locals.multiTenantWeb || user?.role !== "user") {
    throw Object.assign(new Error("当前账号不能在线充值"), { status: 403 });
  }
  return user.id;
}

export const { rechargeAvailability } = payment;

export function createRecharge(req: Request, input: unknown) {
  return payment.createRecharge(requireUserId(req), input, { ip: req.socket.remoteAddress, userAgent: req.get("user-agent") });
}

export function rechargeStatus(req: Request, id: unknown) {
  return payment.rechargeStatus(requireUserId(req), id);
}

export function reconcileRecharge(req: Request, id: unknown) {
  return payment.reconcileRecharge(requireUserId(req), id);
}

export function confirmRecharge(req: Request) {
  if (req.method !== "GET" || !req.res?.locals.multiTenantWeb) {
    throw Object.assign(new Error("不支持此充值通知入口"), { status: 403 });
  }
  const separator = req.originalUrl.indexOf("?");
  return payment.confirmRecharge(separator < 0 ? "" : req.originalUrl.slice(separator + 1));
}
