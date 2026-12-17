import { Router } from "express";
import { rechargeInputSchema } from "@toonflow/payment/config";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

export default Router().post("/", validateFields(rechargeInputSchema.shape), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await u.multiTenant.createRecharge(req, req.body)));
});
