import { Router } from "express";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields(u.episodeRender.startSchema.shape), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const input = u.episodeRender.startSchema.parse(req.body);
  const directory = await u.workspace.resolveWorkspace(req, input.directory);
  res.json(success(await u.episodeRender.start(directory, input.episode, input.taskId, u.multiTenant.requestIdentity(req))));
});
