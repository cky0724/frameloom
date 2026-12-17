import { Router } from "express";
import { emailSchema } from "@toonflow/multi-tenant-auth";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ email: emailSchema, purpose: z.enum(["register", "bind", "reset"]) }), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.multiTenant.issueUserEmailCode(req, req.body.email, req.body.purpose)));
});
