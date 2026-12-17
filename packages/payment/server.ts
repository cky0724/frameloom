import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import { rechargeInputSchema, rechargeOrderIdSchema } from "./config";
import type { RechargeAvailability, RechargeCheckout, RechargeInput } from "./config";

type RechargeOrderRecord = {
  id: string;
  userId: string;
  creditId: string;
  merchantId: string;
  channel: RechargeInput["channel"];
  amountCents: number;
  tradeNo: string | null;
  createdAt: number;
};
type RechargeStore = {
  createRechargeOrder(order: RechargeOrderRecord): Promise<void>;
  getRechargeOrder(id: string): Promise<RechargeOrderRecord | undefined>;
  bindRechargeTrade(id: string, tradeNo: string): Promise<void>;
  getBillingRecord(id: string): Promise<{
    userId: string; kind: string; status: string; currency: string; amountMicros: number; details: Record<string, unknown>;
  } | undefined>;
};
type PaymentOptions = {
  enabled: () => boolean;
  settings: () => { pid?: string; key?: string; notifyOrigin?: string };
  notifyPath: string;
  loopbackOrigin: string;
  local: boolean;
  localConfirmation: boolean;
  loadStore: () => Promise<RechargeStore>;
  credit: (input: { requestId: string; userId: string; currency: "CNY"; amount: string; note: string }) => Promise<unknown>;
};

const notifyFields = new Set(["pid", "trade_no", "out_trade_no", "type", "name", "money", "trade_status", "param", "sign", "sign_type"]);
const tradeNoPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const creditNote = "FrameLoom 在线充值";

function fail(message: string, status: number): never { throw Object.assign(new Error(message), { status }); }

async function accessStore<T>(operation: () => Promise<T>) {
  try { return await operation(); }
  catch (cause) {
    const status = (cause as { status?: unknown } | null)?.status;
    if (typeof status === "number" && status >= 400 && status <= 599) throw cause;
    fail("充值订单暂时无法读写，请联系管理员", 503);
  }
}

function cents(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return;
  const text = String(value);
  if (!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?$/.test(text)) return;
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function formatAmount(amountCents: number) { return (amountCents / 100).toFixed(2); }

function channelMatches(channel: string, value: unknown) {
  return value === channel || channel === "wxpay" && value === "wxpay2";
}

function sign(params: Record<string, string>, key: string) {
  const fields = Object.keys(params).filter(name => name !== "sign" && name !== "sign_type" && params[name]).sort();
  return createHash("md5").update(fields.map(name => `${name}=${params[name]}`).join("&") + key).digest("hex");
}

async function gateway(url: URL, options?: RequestInit) {
  try {
    const response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(3800) });
    if (!response.ok || !response.body) throw new Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 65536) { await reader.cancel(); throw new Error(); }
        text += decoder.decode(value, { stream: true });
      }
    } finally { reader.releaseLock(); }
    const data = z.record(z.string(), z.unknown()).parse(JSON.parse(text + decoder.decode()));
    if (String(data.code) !== "1") throw new Error();
    return data;
  } catch {
    // 查单 URL 含商户密钥，不转发上游响应、URL 或异常堆栈。
    fail("支付网关暂时不可用，请稍后重试", 502);
  }
}

function paymentUrl(value: unknown, base: string, allowQrSchemes = false) {
  if (typeof value !== "string" || !value || value.length > 2000) return;
  const url = URL.parse(value, base);
  if (!url || url.username || url.password) return;
  if (url.protocol === "https:" || (url.protocol === "http:" && url.origin === base)
    || allowQrSchemes && ["weixin:", "alipay:", "alipays:"].includes(url.protocol)) return url.href;
}

export function createPayment(options: PaymentOptions) {
  const activeReconciliations = new Set<string>();

  function configuration() {
    const settings = options.settings();
    const pid = settings.pid?.trim();
    const key = settings.key?.trim();
    const origin = options.localConfirmation ? options.loopbackOrigin : settings.notifyOrigin?.trim();
    if (!pid || !/^[a-zA-Z0-9]{1,64}$/.test(pid) || !key || !origin) return;
    const notifyOrigin = URL.parse(origin);
    if (!notifyOrigin || notifyOrigin.username || notifyOrigin.password || notifyOrigin.search || notifyOrigin.hash || notifyOrigin.pathname !== "/") return;
    if (options.local || options.localConfirmation ? notifyOrigin.origin !== options.loopbackOrigin : notifyOrigin.protocol !== "https:") return;
    return { pid, key, local: options.local, base: options.local ? "http://127.0.0.1:8097" : "https://zpayz.cn", notifyUrl: new URL(options.notifyPath, notifyOrigin).href };
  }

  function rechargeAvailability(): RechargeAvailability {
    const config = options.enabled() ? configuration() : undefined;
    return { rechargeAvailable: !!config, rechargeSimulated: config?.local === true, rechargeReconcile: !!config && options.localConfirmation };
  }

  function requireConfiguration() {
    const config = configuration();
    if (!options.enabled() || !config) fail("在线充值尚未配置", 503);
    return config;
  }

  async function credited(db: RechargeStore, order: RechargeOrderRecord) {
    const record = await db.getBillingRecord(order.creditId);
    if (!record) return false;
    if (record.userId !== order.userId || record.kind !== "credit" || record.status !== "settled" || record.currency !== "CNY"
      || record.amountMicros !== order.amountCents * 10000 || record.details.note !== creditNote) fail("充值账目不一致，请联系管理员", 503);
    return true;
  }

  async function createRecharge(userId: string, input: unknown, client: { ip?: string; userAgent?: string }): Promise<RechargeCheckout> {
    const config = requireConfiguration();
    const value = rechargeInputSchema.parse(input);
    const db = await accessStore(options.loadStore);
    const order: RechargeOrderRecord = {
      id: Array.from({ length: 32 }, (_, i) => randomInt(i === 0 ? 1 : 0, 10)).join(""),
      userId, creditId: randomUUID(), merchantId: config.pid, channel: value.channel,
      amountCents: cents(value.amount)!, tradeNo: null, createdAt: Date.now(),
    };
    await accessStore(() => db.createRechargeOrder(order));
    const ip = (client.ip ?? "").replace(/^::ffff:/, "");
    const amount = formatAmount(order.amountCents);
    const mobile = /Android|iPhone|iPad|Mobile/i.test(client.userAgent ?? "");
    const params: Record<string, string> = {
      pid: config.pid, type: order.channel, out_trade_no: order.id, notify_url: config.notifyUrl,
      name: "FrameLoom 创作平台余额充值", money: amount, clientip: isIP(ip) ? ip : "127.0.0.1", device: mobile ? "mobile" : "pc",
    };
    params.sign = sign(params, config.key);
    params.sign_type = "MD5";
    // ACT: 官方下单文档使用 multipart；附件自带的回环网关仅解析 URL 编码。
    const form = new FormData();
    for (const [name, field] of Object.entries(params)) form.append(name, field);
    const data = await gateway(new URL("/mapi.php", config.base), { method: "POST", body: config.local ? new URLSearchParams(params) : form });
    // ACT: 真实下单的 trade_no 可能只是商户订单号；只有已支付查单的交易号才绑定到订单。
    if (config.local) {
      const tradeNo = data.trade_no;
      if (typeof tradeNo !== "string" || !tradeNoPattern.test(tradeNo)) fail("支付网关未返回有效订单号", 502);
      await bindTrade(db, order.id, tradeNo);
    }
    const payUrl = (mobile ? paymentUrl(data.payurl2, config.base) : undefined) ?? paymentUrl(data.payurl, config.base);
    const qrCode = paymentUrl(data.qrcode, config.base, true);
    const qrImage = paymentUrl(data.img, config.base);
    if (!payUrl && !qrCode && !qrImage) fail("支付网关未返回付款链接或二维码", 502);
    return { id: order.id, amount, payUrl, qrCode, qrImage };
  }

  async function ownedOrder(userId: string, id: unknown) {
    const orderId = rechargeOrderIdSchema.parse(id);
    return accessStore(async () => {
      const db = await options.loadStore();
      const order = await db.getRechargeOrder(orderId);
      if (!order || order.userId !== userId) fail("充值订单不存在", 404);
      return { db, order };
    });
  }

  async function rechargeStatus(userId: string, id: unknown) {
    const { db, order } = await ownedOrder(userId, id);
    return { paid: await accessStore(() => credited(db, order)) };
  }

  async function reconcileRecharge(userId: string, id: unknown) {
    if (!options.localConfirmation) fail("此环境不支持主动确认充值", 403);
    const { db, order } = await ownedOrder(userId, id);
    if (await accessStore(() => credited(db, order))) return { paid: true };
    const config = requireConfiguration();
    if (order.merchantId !== config.pid) fail("此充值订单无法确认，请联系管理员", 409);
    // ACT: 本机单实例每账号每八秒至多发起一次主动查单；回调独立验证。
    if (activeReconciliations.has(order.userId)) return { paid: false };
    if (activeReconciliations.size >= 2048) fail("充值确认繁忙，请稍后重试", 429);
    activeReconciliations.add(order.userId);
    setTimeout(() => activeReconciliations.delete(order.userId), 8000).unref();
    return { paid: await verifyAndCredit(config, db, order) };
  }

  async function confirmRecharge(query: string) {
    const config = requireConfiguration();
    if (query.length > 4096) fail("充值通知无效", 400);
    const fields: Record<string, string> = Object.create(null);
    for (const [name, value] of new URLSearchParams(query)) {
      if (!notifyFields.has(name) || name in fields || /[&\x00-\x1f]/.test(value)) fail("充值通知无效", 400);
      fields[name] = value;
    }
    const { pid, trade_no: tradeNo, out_trade_no: orderId, type, money, trade_status: tradeStatus, sign: signature } = fields;
    if (pid !== config.pid || fields.sign_type !== "MD5" || !signature || !/^[a-f0-9]{32}$/i.test(signature)
      || !timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(sign(fields, config.key), "hex"))) fail("充值通知验签失败", 400);
    if (!orderId || !rechargeOrderIdSchema.safeParse(orderId).success || !tradeNo || !tradeNoPattern.test(tradeNo)
      || tradeStatus !== "TRADE_SUCCESS") fail("充值通知未确认支付成功", 400);
    const db = await accessStore(options.loadStore);
    const order = await accessStore(() => db.getRechargeOrder(orderId));
    if (!order || order.merchantId !== pid || !channelMatches(order.channel, type) || order.amountCents !== cents(money)
      || order.tradeNo && order.tradeNo !== tradeNo) fail("充值通知与本地订单不匹配", 400);
    if (await accessStore(() => credited(db, order))) return;
    if (!await verifyAndCredit(config, db, order, tradeNo)) fail("支付网关尚未确认收到付款", 502);
  }

  async function verifyAndCredit(config: NonNullable<ReturnType<typeof configuration>>, db: RechargeStore, order: RechargeOrderRecord, notifiedTradeNo?: string) {
    const url = new URL("/api.php", config.base);
    url.search = new URLSearchParams({ act: "order", pid: config.pid, key: config.key, out_trade_no: order.id }).toString();
    const data = await gateway(url);
    const merchantMatches = String(data.pid) === order.merchantId || config.local && data.pid === undefined;
    const validChannel = channelMatches(order.channel, data.type) || config.local && data.type === undefined;
    if (data.out_trade_no !== order.id || cents(data.money) !== order.amountCents
      || !merchantMatches || !validChannel) fail("支付网关查单结果与充值订单不匹配", 502);
    if (String(data.status) === "0" && data.trade_status !== "TRADE_SUCCESS") return false;
    const status = config.local && data.status === undefined && data.trade_status === "TRADE_SUCCESS" ? "1" : String(data.status);
    if (status !== "1" || (data.trade_status !== undefined && data.trade_status !== "TRADE_SUCCESS")) fail("支付网关返回了无法确认的订单状态", 502);
    const tradeNo = data.trade_no;
    if (typeof tradeNo !== "string" || !tradeNoPattern.test(tradeNo)
      || notifiedTradeNo && tradeNo !== notifiedTradeNo || order.tradeNo && tradeNo !== order.tradeNo) fail("支付订单号不一致，请联系管理员", 502);

    // ACT: 先固定上游单号；订单是否到账只读原子钱包流水，重试不会在两张表之间留下假成功。
    await bindTrade(db, order.id, tradeNo);
    await options.credit({ requestId: order.creditId, userId: order.userId, currency: "CNY", amount: formatAmount(order.amountCents), note: creditNote });
    return true;
  }

  async function bindTrade(db: RechargeStore, id: string, tradeNo: string) {
    await accessStore(async () => {
      await db.bindRechargeTrade(id, tradeNo);
      if ((await db.getRechargeOrder(id))?.tradeNo !== tradeNo) fail("支付订单号不一致，请联系管理员", 409);
    });
  }

  return { createRecharge, rechargeStatus, reconcileRecharge, confirmRecharge, rechargeAvailability };
}
