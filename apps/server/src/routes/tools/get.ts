import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";
import { isUserAgentTool } from "@/agent/tools";

const router = Router();

export default router.get("/", async (req, res) => {
  const canManage = u.workspace.isLocalWorkspaceRequest(req);
  const restricted = u.multiTenant.requestIdentity(req)?.role === "user";
  const tools = (await u.plugins.listTools()).filter(tool => !restricted || isUserAgentTool(tool.name))
    .map(tool => ({ ...tool, builtin: req.app.locals.builtinPlugins.tool.has(tool.name) }));
  res.json(success({ tools: canManage ? tools : tools.map(tool => ({ ...tool, config: {} })), canManage }));
});
