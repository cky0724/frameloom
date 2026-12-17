import { Router } from "express";
import { emailSchema, passwordSchema } from "@toonflow/multi-tenant-auth";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ email: emailSchema, password: passwordSchema }), async (req, res) => {
  const result = await u.multiTenant.createUser(req, req.body.email, req.body.password);
  res.set("Cache-Control", "no-store").json(success(result));
});
