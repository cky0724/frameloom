import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().get("/", validateFields({ userId: z.uuid(), requestId: z.uuid() }, "query"), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.multiTenant.getUserCharge(req, String(req.query.userId), String(req.query.requestId))));
});
