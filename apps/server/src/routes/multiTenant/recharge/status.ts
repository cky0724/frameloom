import { Router } from "express";
import { rechargeOrderIdSchema } from "@toonflow/payment/config";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().get("/", validateFields({ id: rechargeOrderIdSchema }, "query"), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.multiTenant.rechargeStatus(req, req.query.id)));
});
