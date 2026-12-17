import { z } from "zod";

export const rechargeInputSchema = z.strictObject({
  channel: z.enum(["alipay", "wxpay"]),
  amount: z.string().regex(/^[1-9]\d{1,2}(?:\.\d{1,2})?$/).refine(value => Number(value) >= 10 && Number(value) <= 200, "单笔充值金额须为 10 至 200 元"),
});
export const rechargeOrderIdSchema = z.string().regex(/^\d{32}$/);
export type RechargeInput = z.infer<typeof rechargeInputSchema>;
export type RechargeCheckout = { id: string; amount: string; payUrl?: string; qrCode?: string; qrImage?: string };
export type RechargeAvailability = { rechargeAvailable: boolean; rechargeSimulated: boolean; rechargeReconcile: boolean };
export type RechargeRequest = <T>(config: {
  method: "GET" | "POST";
  url: string;
  data?: unknown;
  params?: Record<string, string>;
  signal: AbortSignal;
}) => Promise<T>;
