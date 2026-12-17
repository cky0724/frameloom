import { Router } from "express";
import { emailSchema } from "@toonflow/multi-tenant-auth";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ email: emailSchema, code: z.string().regex(/^\d{8}$/) }), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.multiTenant.bindUserEmail(req, req.body.email, req.body.code)));
});
