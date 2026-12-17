import { Router } from "express";
import u from "@/utils";

export default Router().get("/", async (req, res) => {
  res.set("Cache-Control", "no-store");
  await u.multiTenant.confirmRecharge(req);
  res.type("text/plain").send("success");
});
