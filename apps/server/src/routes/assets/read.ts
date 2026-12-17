import { lstat } from "@toonflow/file";
import { sendFile } from "@/utils/fileHttp";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

const router = Router();

export default router.get("/", validateFields({ path: z.string().min(1).max(4096), download: z.literal("true").optional() }, "query"), async (req, res, next) => {
  if (u.assets.usesCloudAssets()) {
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", close);
    try {
      const { response, entry } = await u.assets.fetchCloudAsset(req.query.path as string, controller.signal, req.get("range"));
      if (req.query.download === "true") res.attachment(basename(entry.path));
      res.status(response.status).set({ "Content-Type": entry.mimeType, "Cache-Control": "no-store", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff" });
      for (const name of ["Content-Length", "Content-Range", "Accept-Ranges"]) {
        const value = response.headers.get(name);
        if (value) res.set(name, value);
      }
      if (response.body) await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), res);
      else res.end();
    } finally { res.off("close", close); }
    return;
  }
  const root = await u.assets.getAssetsDirectory();
  const { directory, path } = await u.workspaceFile.resolveWorkspacePath(root, req.query.path as string);
  u.workspaceFile.protectWorkspaceRoot(directory, path);
  if (!(await lstat(path)).isFile()) throw Object.assign(new Error("只能读取文件"), { status: 400 });
  if (req.query.download === "true") res.attachment(basename(path));
  res.set({ "Cache-Control": "no-store", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff" });
  await sendFile(res, path, { dotfiles: "allow" }, err => { if (err) next(err); });
});
