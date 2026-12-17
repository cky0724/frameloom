import { Router } from "express";
import { emailSchema, passwordSchema } from "@toonflow/multi-tenant-auth";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ email: emailSchema, password: passwordSchema, code: z.string().regex(/^\d{8}$/) }), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.multiTenant.resetUserPasswordByEmail(req, req.body.email, req.body.password, req.body.code)));
});
