import { sanitizeJsonValue } from "../shared/json";
import type { Locale } from "../shared/types";

export type Backend = {
  invoke: (method: string, params?: any) => Promise<any>;
};

function pause(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export function saveTextFile(content: string, filename: string, mimeType: string, doc = document) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = doc.createElement("a");
  try {
    a.href = url;
    a.download = filename;
    a.hidden = true;
    doc.body.append(a);
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export class RpcClient {
  locale?: Locale;
  private thumbCache = new Map<string, string>();
  private slideCache = new Map<string, string>();

  constructor(
    private backend: Backend,
    readonly signal?: AbortSignal,
  ) {}

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    signal = this.signal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const safeParams = (sanitizeJsonValue(params) ?? {}) as Record<string, unknown>;
    let v = await this.backend.invoke("museion/" + method, safeParams);
    while (v?.operationId && v.status === "pending") {
      await pause(250, signal);
      signal?.throwIfAborted();
      v = await this.backend.invoke("museion/operations/get", {
        operationId: v.operationId,
      });
    }
    signal?.throwIfAborted();
    return v as T;
  }

  async loadThumbDataUrl(meetingId: string, pageId: string): Promise<string> {
    const key = `${meetingId}:${pageId}`;
    const hit = this.thumbCache.get(key);
    if (hit) return hit;
    const res = await this.call<{ dataUrl: string }>("media/thumb", {
      meetingId,
      pageId,
    });
    this.thumbCache.set(key, res.dataUrl);
    return res.dataUrl;
  }

  async loadFullSlideDataUrl(meetingId: string, pageId: string): Promise<string> {
    const key = `${meetingId}:${pageId}`;
    const hit = this.slideCache.get(key);
    if (hit) return hit;

    const chunks: Uint8Array[] = [];
    let offset = 0;
    let mimeType = "image/png";
    let totalBytes = 0;

    while (true) {
      const part = await this.call<{
        mimeType: string;
        totalBytes: number;
        nextOffset: number | null;
        eof: boolean;
        base64: string;
      }>("media/slide-chunk", {
        meetingId,
        pageId,
        offset,
        limit: 256 * 1024,
      });
      mimeType = part.mimeType;
      totalBytes = part.totalBytes;
      const bin = atob(part.base64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      chunks.push(arr);
      if (part.eof || part.nextOffset == null) break;
      offset = part.nextOffset;
    }

    const merged = new Uint8Array(totalBytes);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.length;
    }
    let b64 = "";
    for (let i = 0; i < merged.length; i += 8192) {
      b64 += String.fromCharCode(...merged.subarray(i, i + 8192));
    }
    const url = `data:${mimeType};base64,${btoa(b64)}`;
    this.slideCache.set(key, url);
    return url;
  }
}

export function watchEvents(
  rpc: RpcClient,
  doc: Document,
  signal: AbortSignal,
  onEvents: () => void,
) {
  let seq = 0;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (!signal.aborted && !doc.hidden) {
      timer = setTimeout(poll, ms);
    }
  };

  async function poll() {
    if (busy || signal.aborted || doc.hidden) return;
    busy = true;
    try {
      const res = await rpc.call<{ events: unknown[]; latestSeq: number }>(
        "events/since",
        { seq },
        signal,
      );
      if (res.latestSeq > seq) {
        seq = res.latestSeq;
        if (res.events.length > 0 && !signal.aborted) {
          onEvents();
        }
      }
    } catch {
      // retry quietly on next tick
    } finally {
      busy = false;
      schedule(1800);
    }
  }

  const vis = () => {
    clearTimeout(timer);
    if (!doc.hidden) void poll();
  };
  const stop = () => {
    clearTimeout(timer);
    doc.removeEventListener("visibilitychange", vis);
  };
  if (!signal.aborted) {
    doc.addEventListener("visibilitychange", vis);
    signal.addEventListener("abort", stop, { once: true });
    void poll();
  }
}
