import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";
import { isUserAgentTool } from "@/agent/tools";

export default Router().get("/", async (req, res) => {
  const tools = await u.plugins.listTools();
  const restricted = u.multiTenant.requestIdentity(req)?.role === "user";
  // ACT: 复用本次读取的版本；界面请求仍检查当前启用状态和源码版本。
  const renderers = tools.filter(tool => (!restricted || isUserAgentTool(tool.name)) && tool.enabled && !tool.loadError && tool.components.length)
    .map(tool => ({ name: tool.name, tools: tool.components, url: `/api/tools/client?name=${tool.name}&version=${tool.revision}` }));
  res.set("Cache-Control", "no-cache").json(success(renderers));
});
