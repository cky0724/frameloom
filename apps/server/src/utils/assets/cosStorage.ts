import { createHash, createHmac } from "node:crypto";
import { z } from "zod";

export const storageSchema = z.strictObject({
  provider: z.literal("tencentCos"),
  bucket: z.string().regex(/^[a-z0-9][a-z0-9-]*-\d+$/),
  region: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/).max(64),
  prefix: z.string().regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]*\/)+$/).max(300),
  secretId: z.string().min(1), secretKey: z.string().min(1),
  expiresIn: z.number().int().min(3600).max(86400),
  retentionEnabled: z.boolean().optional(),
});
export type StorageConfiguration = z.infer<typeof storageSchema>;

function encode(value: string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function signedUrl(config: StorageConfiguration, method: string, key: string, expiresIn = 600, query: Record<string, string> = {}) {
  if (key && (!key.startsWith(config.prefix) || key.includes("..") || /[\\\u0000-\u001f]/.test(key))) throw new Error("COS 对象超出平台素材目录");
  const path = `/${key.split("/").map(encode).join("/")}`;
  const host = `${config.bucket}.cos.${config.region}.myqcloud.com`;
  const now = Math.floor(Date.now() / 1000) - 60;
  const keyTime = `${now};${now + expiresIn + 60}`;
  const entries = Object.entries(query).map(([name, value]) => [encode(name.toLowerCase()), encode(value)] as const).sort(([a], [b]) => a.localeCompare(b));
  const canonicalQuery = entries.map(([name, value]) => `${name}=${value}`).join("&");
  const signKey = createHmac("sha1", config.secretKey).update(keyTime).digest("hex");
  const httpString = `${method.toLowerCase()}\n${path}\n${canonicalQuery}\nhost=${encode(host)}\n`;
  const stringToSign = `sha1\n${keyTime}\n${createHash("sha1").update(httpString).digest("hex")}\n`;
  const signature = createHmac("sha1", signKey).update(stringToSign).digest("hex");
  const authorization = `q-sign-algorithm=sha1&q-ak=${encode(config.secretId)}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=host&q-url-param-list=${entries.map(([name]) => name).join(";")}&q-signature=${signature}`;
  return `https://${host}${path}?${canonicalQuery ? canonicalQuery + "&" : ""}${authorization}`;
}

export async function putObject(config: StorageConfiguration, key: string, content: Buffer, mimeType: string, signal?: AbortSignal) {
  const response = await fetch(signedUrl(config, "PUT", key), {
    method: "PUT", body: new Uint8Array(content), headers: { "Content-Type": mimeType, "Content-MD5": createHash("md5").update(content).digest("base64"),
      "x-cos-forbid-overwrite": "true" }, redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000),
  }).catch(() => { throw Object.assign(new Error("COS 素材上传未确认成功，请稍后检查素材库，不要重复提交"), { status: 502 }); });
  await response.body?.cancel();
  if (!response.ok) throw Object.assign(new Error(`COS 素材上传失败：HTTP ${response.status}`), { status: 502 });
}

// 仅由管理员显式运行配置命令，普通启动、构建和业务请求不修改桶生命周期。
export async function configureRetention(config: StorageConfiguration) {
  if (config.bucket !== "kk-1416390759" || config.region !== "ap-guangzhou" || config.prefix !== "teraviz/media/kk-portal/") {
    throw new Error("自动清理仅获授权用于指定 COS 桶的 teraviz/media/kk-portal/ 目录");
  }
  async function read() {
    const response = await fetch(signedUrl(config, "GET", "", 600, { lifecycle: "" }), { redirect: "error", signal: AbortSignal.timeout(30000) })
      .catch(() => { throw new Error("COS 生命周期读取连接失败，未修改规则"); });
    const body = await response.text();
    if (response.status === 404 && /<Code>NoSuchLifecycleConfiguration<\/Code>/.test(body)) return "<LifecycleConfiguration></LifecycleConfiguration>";
    if (!response.ok) throw new Error(`读取 COS 生命周期失败：HTTP ${response.status}`);
    if (body.length > 1024 * 1024 || !/<LifecycleConfiguration(?:\s[^>]*)?>[\s\S]*<\/LifecycleConfiguration>/.test(body)) throw new Error("COS 生命周期格式无效，未修改规则");
    return body;
  }
  const previous = await read();
  const rule = `<Rule><ID>kkPortalRetention</ID><Filter><Prefix>${config.prefix}</Prefix></Filter><Status>Enabled</Status><Expiration><Days>30</Days></Expiration></Rule>`;
  let found = false;
  const preserved = previous.replace(/<Rule(?:\s[^>]*)?>[\s\S]*?<\/Rule>/g, value => {
    if (!/<ID>kkPortalRetention<\/ID>/.test(value)) return value;
    if (found || !value.includes(`<Prefix>${config.prefix}</Prefix>`)) throw new Error("COS 已有同名生命周期规则冲突，未修改规则");
    found = true;
    return rule;
  });
  const body = found ? preserved : preserved.replace("</LifecycleConfiguration>", `${rule}</LifecycleConfiguration>`);
  if (body !== previous) {
    if (await read() !== previous) throw new Error("COS 生命周期已被其他操作修改，请重新执行");
    const response = await fetch(signedUrl(config, "PUT", "", 600, { lifecycle: "" }), {
      method: "PUT", body, headers: { "Content-Type": "application/xml", "Content-MD5": createHash("md5").update(body).digest("base64") },
      redirect: "error", signal: AbortSignal.timeout(30000),
    }).catch(() => { throw new Error("COS 生命周期保存连接中断，结果未知，请先回读确认"); });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`保存 COS 生命周期失败：HTTP ${response.status}`);
  }
  const saved = await read();
  if (!saved.includes("<ID>kkPortalRetention</ID>") || !saved.includes(`<Prefix>${config.prefix}</Prefix>`) || !saved.includes("<Days>30</Days>")) {
    throw new Error("COS 生命周期回读未确认成功");
  }
  return { prefix: config.prefix, retentionDays: 30, enabled: true };
}
