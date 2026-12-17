import { EventSourceParserStream } from "eventsource-parser/stream";
import { createFfmpegClient } from "./client";
import type { BrowserFfmpegRequest, FfmpegRemoteEvent } from "./browserTypes";
export type { BrowserFfmpegCommand, BrowserFfmpegFactory, BrowserFfmpegOptions, BrowserFfmpegEvents } from "./browserTypes";
export type { FfprobeData, FilterSpecification, ScreenshotsConfig } from "./types";

function remoteError(value: unknown) {
  const details = value as { message?: string; name?: string; code?: string };
  return Object.assign(new Error(details.message || "FFmpeg 执行失败"), details);
}
async function request(input: BrowserFfmpegRequest, signal?: AbortSignal) {
  const response = await fetch("/api/ffmpeg/execute", {
    method: "POST", headers: { "Content-Type": "application/json", "x-toonflow-workspace": "1" },
    body: JSON.stringify(input), signal,
  });
  if (!response.ok) throw remoteError(await response.json());
  return response;
}
export async function createBrowserFfmpeg(directory: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const prepared = await request({ directory, requestId: crypto.randomUUID(), options: {}, calls: [], operation: { method: "prepare", args: [] } }, signal);
  const result = await prepared.json() as { code: number; message?: string };
  if (result.code !== 200) throw remoteError(result);
  return createFfmpegClient(directory, async (input, emit, requestSignal) => {
    const transport = new AbortController();
    let finished = false;
    let ready = false;
    let cancellation: Promise<void> | undefined;
    const cancel = () => {
      if (!ready || finished || cancellation) return;
      cancellation = request({ ...input, options: {}, calls: [], operation: { method: "cancel", args: [] } })
        .then(() => {}).catch(error => console.error("FFmpeg 取消请求失败", error))
        .finally(() => transport.abort(requestSignal.reason));
    };
    requestSignal.addEventListener("abort", cancel, { once: true });
    try {
      requestSignal.throwIfAborted();
      const response = await request(input, transport.signal);
      ready = true;
      if (requestSignal.aborted) cancel();
      if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("FFmpeg 响应不是事件流");
      const reader = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream()).getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          requestSignal.throwIfAborted();
          if (done) break;
          if (!value.data) continue;
          const event = JSON.parse(value.data) as FfmpegRemoteEvent;
          finished = ["error", "end", "result"].includes(event.event);
          emit(event);
          if (finished) break;
        }
        if (!finished) throw new Error("FFmpeg 连接已断开，未收到完成结果");
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } catch (error) {
      if (requestSignal.aborted) await cancellation;
      throw error;
    } finally { requestSignal.removeEventListener("abort", cancel); }
  }, signal);
}
