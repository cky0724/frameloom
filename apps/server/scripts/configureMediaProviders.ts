import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { readFile } from "@toonflow/file";
import { z } from "zod";
import type { ModelProvider, ModelRoute } from "@toonflow/multi-tenant-models";
import { modelGateway } from "@/utils/multiTenant/gateway";
import { mediaModelsSchema, replaceMediaProviderModels } from "@/utils/media/provider";
import { referenceStorageSchema } from "@/utils/media/referenceStorage";
import { configureRetention } from "@/utils/assets/cosStorage";
import { openDatabase } from "@toonflow/multi-tenant-db";
import conf from "@/utils/conf";

const root = resolve(import.meta.dirname, "../../..");
const catalog = z.object({ providers: z.array(z.object({ id: z.string(), label: z.string(), service: z.enum(["aigas", "aiComing"]), models: mediaModelsSchema })) })
  .parse(JSON.parse(await readFile(resolve(root, "packages/providers/src/media/mediaCatalog.json"), "utf8")));
const template = await readFile(resolve(root, "packages/providers/src/media/mediaRelay.ts"), "utf8");

if (!Bun.argv.includes("--apply")) {
  console.log(JSON.stringify({ apply: false, providers: catalog.providers.map(provider => ({ id: provider.id, models: provider.models.length })) }));
} else {
  const previous = await modelGateway.getProviders();
  const providers: ModelProvider[] = previous.providers.map(({ kind, id, label, source, config }) => ({ kind, id, label, source, config }));
  let storage: z.infer<typeof referenceStorageSchema> | undefined;
  if (process.env.COS_CREDENTIALS_FILE) {
    const values = Object.fromEntries((await readFile(process.env.COS_CREDENTIALS_FILE, "utf8")).split(/\r?\n/).flatMap(line => {
      const match = /^\s*(?:export\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!match) return [];
      let value = match[2]!;
      if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
      return [[match[1]!, value]];
    }));
    const previousStorage = providers.find(provider => provider.kind === "media" && provider.id === "aiComing")?.config.referenceStorage;
    const retentionEnabled = referenceStorageSchema.safeParse(previousStorage).data?.retentionEnabled === true;
    storage = referenceStorageSchema.parse({ provider: "tencentCos", bucket: process.env.COS_BUCKET,
      region: process.env.COS_REGION, prefix: process.env.COS_PREFIX, expiresIn: 86400,
      secretId: values.TERAVIZ_COS_SECRET_ID, secretKey: values.TERAVIZ_COS_SECRET_KEY, retentionEnabled });
  }
  if (Bun.argv.includes("--enableRetention")) {
    if (!storage) throw new Error("启用生命周期须提供完整 COS 配置");
    await configureRetention(storage);
    storage.retentionEnabled = true;
  }
  const available = new Map<string, Set<string>>();
  const statuses: { id: string; status: number; authorized: number }[] = [];
  for (const item of catalog.providers) {
    const existing = providers.find(provider => provider.kind === "media" && provider.id === item.id);
    const variable = ({ aigas: "AIGAS_API_KEY", aigasSd: "AIGAS_SD_API_KEY", aiComing: "AICOMING_API_KEY" } as Record<string, string>)[item.id];
    const key = variable ? process.env[variable]?.trim() ?? existing?.config.apiKey : undefined;
    if (typeof key !== "string" || !key) throw new Error(`缺少 ${item.id} 的服务端密钥`);
    const response = await fetch(`${item.service === "aigas" ? "https://www.aigasapi.com" : "https://api.aicoming.top"}/v1/models`, {
      headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(30000),
    });
    let ids = new Set<string>();
    if (response.ok) {
      const data = z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await response.json());
      ids = new Set(data.data.map(model => model.id));
    } else {
      await response.body?.cancel();
      if (![401, 403].includes(response.status)) throw new Error(`${item.id} 目录查询失败：HTTP ${response.status}，配置未保存`);
    }
    statuses.push({ id: item.id, status: response.status, authorized: ids.size });
    available.set(item.id, ids);
    const source = replaceMediaProviderModels(template.replace('id: "mediaRelay"', `id: ${JSON.stringify(item.id)}`)
      .replace('label: "媒体接口适配器"', `label: ${JSON.stringify(item.label)}`), item.models);
    const provider: ModelProvider = { kind: "media", id: item.id, label: item.label, source,
      config: { ...existing?.config, apiKey: key, ...(storage ? { referenceStorage: storage } : {}) } };
    if (existing) providers[providers.indexOf(existing)] = provider;
    else providers.push(provider);
  }
  const saved = await modelGateway.saveProviders(providers, previous.revision);
  const snapshot = await modelGateway.read();
  if (snapshot.revision !== saved.revision) throw new Error("模型配置已被其他管理员更新，请重新加载；供应商已保存，路由尚未保存");
  const routes: ModelRoute[] = [...snapshot.routes];
  const added: ModelRoute[] = [];
  let refreshed = 0;
  let disabled = 0;
  for (const provider of catalog.providers) {
    for (const model of provider.models) {
      const price = z.object({ mode: z.enum(["perRequest", "perSecond"]), saleAmount: z.string(), costAmount: z.string() }).parse(model.pricing);
      const enabled = !model.disabledReason && available.get(provider.id)?.has(String(model.apiModel)) === true;
      const existing = routes.find(route => route.target === "backend" && route.providerId === provider.id && route.upstreamModelId === model.id);
      if (existing) {
        if (existing.enabled && !enabled) { existing.enabled = false; disabled++; }
        // ACT: 价格刷新仅由管理员显式运行；保持原 routeId、公有别名和手工停用状态。
        if (Bun.argv.includes("--refreshRoutes")) {
          existing.label = `${provider.label} · ${model.label}`.slice(0, 128);
          existing.salePrice = { mode: price.mode, currency: "CNY", amount: price.saleAmount };
          existing.costPrice = { mode: price.mode, currency: "CNY", amount: price.costAmount };
          refreshed++;
        }
        continue;
      }
      const suffix = createHash("sha256").update(JSON.stringify([provider.id, model.id])).digest("hex").slice(0, 10);
      const readable = model.id.replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 84);
      const route: ModelRoute = {
        id: randomUUID(), publicId: `${provider.id}.${readable}.${suffix}`, label: `${provider.label} · ${model.label}`.slice(0, 128),
        type: model.type, enabled,
        target: "backend", providerId: provider.id, upstreamModelId: model.id,
        salePrice: { mode: price.mode, currency: "CNY", amount: price.saleAmount },
        costPrice: { mode: price.mode, currency: "CNY", amount: price.costAmount },
      };
      added.push(route);
      routes.push(route);
    }
  }
  const result = await modelGateway.save(routes, snapshot.revision);
  const database = await openDatabase(dirname(conf.path));
  if (!database) throw new Error("供应商和路由已保存，但素材库数据库不可用");
  await database.initializeAssetLibrary();
  const configured = routes.filter(route => route.target === "backend" && catalog.providers.some(provider => provider.id === route.providerId));
  console.log(JSON.stringify({ revision: result.revision, providers: statuses, added: added.length, refreshed, disabledExisting: disabled,
    enabled: configured.filter(route => route.enabled).length, disabled: configured.filter(route => !route.enabled).length,
    referenceStorage: storage ? { bucket: storage.bucket, prefix: storage.prefix, expiresIn: storage.expiresIn, retentionEnabled: storage.retentionEnabled === true } : "preserved" }));
}
