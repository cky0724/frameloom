import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  directory: z.string().min(1).max(4096),
  page: z.number().int().min(1).max(10000), pageSize: z.number().int().min(1).max(50),
  state: z.enum(["running", "interrupted", "succeeded", "failed", "cancelled"]).optional(),
  mediaType: z.enum(["image", "video", "audio"]).optional(), search: z.string().max(256).optional(),
}), async (req, res) => {
  const cwd = await u.workspace.resolveWorkspace(req, req.body.directory);
  res.set("Cache-Control", "no-store").json(success(await u.mediaTasks.list(cwd, req.body, u.multiTenant.requestIdentity(req))));
});
