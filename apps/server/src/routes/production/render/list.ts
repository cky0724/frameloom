import { Router } from "express";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields(u.episodeRender.listSchema.shape), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const input = u.episodeRender.listSchema.parse(req.body);
  const directory = await u.workspace.resolveWorkspace(req, input.directory);
  res.json(success(await u.episodeRender.list(directory, input.episodeId, u.multiTenant.requestIdentity(req))));
});
