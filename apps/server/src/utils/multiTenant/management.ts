import type { Request } from "express";
import type { ModelProvider, ModelRoute } from "@toonflow/multi-tenant-models/config";
import type { BillingCredit } from "@toonflow/multi-tenant-billing/config";
import { authorize } from "./index";
import { requestIdentity } from "./runtime";
import { modelGateway } from "./gateway";
import { rechargeAvailability } from "./recharge";
import { assertAppRequest } from "@/utils/mcp/control";

export async function getModelRouting(req: Request) {
  await authorize(req);
  return modelGateway.read();
}

export async function getAvailableModels(req: Request) {
  await authorize(req);
  return modelGateway.available();
}

export async function saveModelRouting(req: Request, input: ModelRoute[], expectedRevision: number) {
  await authorize(req);
  return modelGateway.save(input, expectedRevision);
}

export async function getModelProviders(req: Request) {
  await authorize(req);
  return modelGateway.getProviders();
}

export async function saveModelProviders(req: Request, providers: ModelProvider[], expectedRevision: number) {
  await authorize(req);
  return modelGateway.saveProviders(providers, expectedRevision);
}

export async function inspectModelProvider(req: Request, kind: ModelProvider["kind"], source: string, config: ModelProvider["config"], models?: unknown) {
  await authorize(req);
  return modelGateway.inspectProvider(kind, source, config, models);
}

export async function getUserBilling(req: Request, userId: string) {
  await authorize(req);
  return modelGateway.readBalance(userId);
}

export async function getUserCharge(req: Request, userId: string, requestId: string) {
  await authorize(req);
  return modelGateway.getCharge(requestId, userId);
}

export async function creditUserBalance(req: Request, input: BillingCredit) {
  await authorize(req);
  return modelGateway.credit(input);
}

export async function releaseUserReservation(req: Request, userId: string, requestId: string, reason: string) {
  await authorize(req);
  return modelGateway.releaseReservation(userId, requestId, { actorId: "admin", reason });
}

export async function readOwnBalance(req: Request) {
  assertAppRequest(req);
  const user = requestIdentity(req);
  if (!user) throw Object.assign(new Error("请先登录 Toonflow"), { status: 401 });
  if (user.role !== "user") return { wallets: [], transactions: [] };
  return { ...await modelGateway.readBalance(user.id), ...rechargeAvailability() };
}
