import { Router } from "express";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields(u.videoRecreationTasks.schemas.list.shape), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const input = u.videoRecreationTasks.schemas.list.parse(req.body);
  const directory = await u.workspace.resolveWorkspace(req, input.directory);
  res.set("Cache-Control", "no-store").json(success(await u.videoRecreationTasks.list(directory, u.multiTenant.requestIdentity(req))));
});
