import { vi } from "vitest";

// 由调用方保留各自的默认适配器和便捷方法，拦截器按 Axios 实际顺序运行。
export function axiosInstance(AxiosHeaders: typeof import("axios").AxiosHeaders, cfg: any,
  transportRequest: (config: any) => Promise<unknown>, adapter?: typeof transportRequest) {
  const reqHandlers: any[] = [];
  const resHandlers: any[] = [];
  return {
    defaults: { baseURL: cfg?.baseURL, adapter },
    interceptors: {
      request: { use: (fn: any) => reqHandlers.push(fn) },
      response: { use: (fn: any) => resHandlers.push(fn) },
    },
    request: vi.fn(async (config: any) => {
      let cfg = { ...config, headers: new AxiosHeaders(config.headers) };
      for (const h of reqHandlers.slice().reverse()) cfg = (await h(cfg)) ?? cfg;
      let response: any;
      if (typeof cfg.adapter === "function") {
        response = await cfg.adapter(cfg);
      } else {
        response = await transportRequest(cfg);
      }
      let resp = response;
      for (const h of resHandlers) resp = (await h(resp)) ?? resp;
      return resp;
    }),
  };
}
