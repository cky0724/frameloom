import { z } from "zod";

const relativePath = z.string().max(4096).refine(value => !value || !/[\\:\x00-\x1f]/.test(value) && !value.startsWith("/")
  && value.split("/").every(part => part && part !== "." && part !== ".."), "只能引用项目内的相对路径");
const number = z.number().finite();
const reference = z.object({ canvasPath: relativePath, nodeId: z.string().min(1).max(256) }).nullable();
export const episodeSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*$/), name: z.string().min(1).max(120).refine(value => !!value.trim()),
  shots: z.array(z.object({
    id: z.string().min(1).max(128), name: z.string().min(1).max(120), video: reference, voice: reference.optional(),
    edit: z.object({
      videoPath: relativePath.refine(Boolean, "请关联镜头视频"), videoStart: number.min(0).max(86400), duration: number.min(0.1).max(600),
      voicePath: relativePath, voiceStart: number.min(0).max(86400), voiceDuration: number.min(0).max(86400), voiceOffset: number.min(0).max(86400),
      originalVolume: number.min(0).max(2), voiceVolume: number.min(0).max(2),
      captions: z.array(z.object({ id: z.string().min(1).max(128), start: number.min(0).max(600), end: number.min(0).max(600), text: z.string().max(2000) })).max(1000),
    }),
  })).min(1),
  assembly: z.object({
    size: z.enum(["portrait", "landscape", "square"]), musicPath: relativePath, musicStart: number.min(0).max(86400), musicVolume: number.min(0).max(2),
    burnSubtitles: z.boolean(), fontSize: number.int().min(12).max(36),
  }),
});
export const startSchema = z.object({ taskId: z.uuid().toLowerCase(), directory: z.string().min(1).max(4096), episode: episodeSchema });
export const taskSchema = z.object({ taskId: z.uuid().toLowerCase(), directory: z.string().min(1).max(4096) });
export const listSchema = z.object({ directory: z.string().min(1).max(4096), episodeId: z.string().min(1).max(128).optional() });
