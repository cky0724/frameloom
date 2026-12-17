import { chainMethods, queryMethods, runMethods } from "./browserTypes";
import type { BrowserFfmpegCommand, BrowserFfmpegFactory, BrowserFfmpegOptions, BrowserFfmpegRequest, FfmpegCall, FfmpegRemoteEvent } from "./browserTypes";
export type { BrowserFfmpegCommand, BrowserFfmpegFactory } from "./browserTypes";
export type FfmpegExecutor = (request: BrowserFfmpegRequest, emit: (event: FfmpegRemoteEvent) => void, signal: AbortSignal) => Promise<void>;

const chainNames = new Set<string>(chainMethods);
const runNames = new Set<string>(runMethods);
const queryNames = new Set<string>(queryMethods);
type Listener = (...args: any[]) => void;

function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, item) => {
    if (["function", "symbol", "bigint"].includes(typeof item) || (typeof item === "number" && !Number.isFinite(item))) {
      throw new Error("浏览器 FFmpeg 参数必须可序列化；请传入工作区文件路径");
    }
    return item;
  }));
}

function createCall(method: string, args: unknown[]): FfmpegCall {
  // JSON 会把位置参数 undefined 变成 null；保留原生可选参数的含义。
  return snapshot({ method, args, undefinedArgs: args.flatMap((value, index) => value === undefined ? [index] : []) });
}

function remoteError(value: unknown) {
  const details = value as { message?: string; name?: string; code?: string };
  return Object.assign(new Error(details.message || "FFmpeg 执行失败"), details);
}

/** 复用同一 fluent 协议；传输由浏览器或受控服务端执行器提供。 */
export function createFfmpegClient(directory: string, execute: FfmpegExecutor, signal?: AbortSignal): BrowserFfmpegFactory {
  function createCommand(options: BrowserFfmpegOptions, calls: FfmpegCall[] = []): BrowserFfmpegCommand {
    const listeners = new Map<string, { callback: Listener; once: boolean }[]>();
    let active: AbortController | undefined;
    function emit(event: string, args: unknown[]) {
      const handlers = [...(listeners.get(event) ?? [])];
      if (event === "error" && !handlers.length) {
        queueMicrotask(() => { throw args[0]; });
      }
      for (const item of handlers) {
        if (item.once) listeners.set(event, (listeners.get(event) ?? []).filter(entry => entry !== item));
        item.callback(...args);
      }
    }

    function start(operation: FfmpegCall, callback?: Listener) {
      if (active) throw new Error("当前 FFmpeg 命令正在执行；并行处理请使用 clone()");
      const input = snapshot({ directory, requestId: crypto.randomUUID(), options, calls, operation });
      const controller = active = new AbortController();
      const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      void execute(input, event => {
        const { event: name, args } = event;
        if (["error", "end", "result"].includes(name)) active = undefined;
        if (name === "error") {
          const error = remoteError(args[0]);
          if (callback) callback(error); else emit("error", [error, ...args.slice(1)]);
        } else if (name === "result") callback?.(null, args[0]);
        else emit(name, args);
      }, requestSignal).catch(error => {
        active = undefined;
        if (callback) callback(error); else emit("error", [error]);
      });
    }

    const command = new Proxy({} as BrowserFfmpegCommand, {
      get(_target, name: string) {
        if (["on", "once", "addListener"].includes(name)) return (event: string, callback: Listener) => {
          if (typeof callback !== "function") throw new Error("FFmpeg 事件监听器必须是函数");
          listeners.set(event, [...(listeners.get(event) ?? []), { callback, once: name === "once" }]);
          return command;
        };
        if (["off", "removeListener"].includes(name)) return (event: string, callback: Listener) => {
          const handlers = listeners.get(event) ?? [];
          const index = handlers.findLastIndex(item => item.callback === callback);
          if (index >= 0) handlers.splice(index, 1);
          return command;
        };
        if (name === "removeAllListeners") return (event?: string) => {
          if (event) listeners.delete(event);
          else listeners.clear();
          return command;
        };
        if (name === "kill") return (mode = "SIGKILL") => {
          if (!["SIGKILL", "SIGTERM"].includes(mode)) throw new Error("浏览器 FFmpeg 仅支持取消任务");
          active?.abort(new DOMException("FFmpeg 任务已取消", "AbortError"));
          return command;
        };
        if (["preset", "usingPreset"].includes(name)) return (preset: (command: BrowserFfmpegCommand) => void) => {
          if (typeof preset !== "function") throw new Error("浏览器 FFmpeg 预设请使用本地函数");
          preset(command);
          return command;
        };
        if (name === "clone") return () => createCommand(snapshot(options), [...snapshot(calls), { method: "clone", args: [] }]);
        if (queryNames.has(name)) return (...args: unknown[]) => {
          const callback = args.pop();
          if (typeof callback !== "function") throw new Error("FFmpeg 查询需要回调函数");
          start(createCall(name, args), callback as Listener);
        };
        if (runNames.has(name) || chainNames.has(name)) return (...args: unknown[]) => {
          const call = createCall(name, args);
          if (runNames.has(name)) start(call);
          else {
            if (active) throw new Error("FFmpeg 执行期间不能修改配置");
            calls.push(call);
          }
          return name === "run" ? undefined : command;
        };
        // 不伪装 Promise、Node.js Stream 或子进程，未知属性按普通对象返回 undefined。
        return undefined;
      },
    });
    return command;
  }

  const factory = ((input?: string | BrowserFfmpegOptions, options?: BrowserFfmpegOptions) => {
    return createCommand(snapshot(typeof input === "object" ? input : { ...options, source: input }));
  }) as BrowserFfmpegFactory;
  for (const method of queryMethods) {
    Object.assign(factory, { [method]: (...args: unknown[]) => {
      const command = method === "ffprobe" ? factory(args.shift() as string) : factory();
      Reflect.apply(command[method], command, args);
    } });
  }
  return factory;
}
