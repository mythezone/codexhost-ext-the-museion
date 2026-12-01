import { randomBytes } from "node:crypto";
import http from "node:http";

export interface HudState {
  meetingId: string | null;
  title: string;
  status: string;
  frozen: boolean;
  micEnabled: boolean;
  keepAudio: boolean;
  chapterTitle: string;
  pageNumber: number;
  nudgeText: string | null;
  nudgeArtifactId: string | null;
  elapsedSec: number;
}

export class HudServer {
  private server?: http.Server;
  private port?: number;
  private readonly token = randomBytes(16).toString("hex");

  constructor(
    private readonly getState: () => HudState,
    private readonly onAction: (action: string, payload: Record<string, unknown>) => Promise<unknown>,
  ) {}

  async start(): Promise<string> {
    if (this.port) {
      return `http://127.0.0.1:${this.port}/hud?token=${this.token}`;
    }
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.searchParams.get("token") !== this.token) {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("Forbidden");
        return;
      }
      if (req.method === "GET" && url.pathname === "/hud") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(this.renderHtml());
        return;
      }
      if (req.method === "GET" && url.pathname === "/state") {
        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(this.getState()));
        return;
      }
      if (req.method === "POST" && url.pathname === "/action") {
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (c) => {
          body += c;
          if (body.length > 65536) req.destroy();
        });
        req.on("end", async () => {
          try {
            const parsed = JSON.parse(body || "{}") as {
              action?: string;
              payload?: Record<string, unknown>;
            };
            const value = await this.onAction(
              String(parsed.action || ""),
              parsed.payload ?? {},
            );
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true, value: value ?? null }));
          } catch (e) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                ok: false,
                error: e instanceof Error ? e.message : "Action failed",
              }),
            );
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(0, "127.0.0.1", () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") this.port = addr.port;
        resolve();
      });
    });

    return `http://127.0.0.1:${this.port}/hud?token=${this.token}`;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const s = this.server;
    this.server = undefined;
    this.port = undefined;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      setTimeout(resolve, 250).unref();
    });
  }

  private renderHtml(): string {
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; background: transparent; overflow: hidden;
    font-family: ui-rounded, "SF Pro Rounded", -apple-system, "PingFang SC", sans-serif;
    user-select: none;
  }
  .pill {
    margin: 6px; padding: 8px 12px; border-radius: 13px;
    background: rgba(255, 255, 255, 0.96); color: #10254c;
    border: 1.5px solid #10254c; box-shadow: 0 8px 24px rgba(16, 37, 76, 0.16);
    display: flex; flex-direction: column; gap: 8px;
  }
  .bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .meta { display: flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 700; min-width: 0; }
  .dot { width: 8px; height: 8px; border-radius: 99px; background: #d93025; flex: none; }
  .dot.frozen { background: #1356ed; }
  .title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; }
  .btns { display: flex; align-items: center; gap: 4px; }
  button {
    border: 1.2px solid #8398b7; border-radius: 8px; background: #f3f7fe; color: #10254c;
    font: inherit; font-size: 11px; font-weight: 700; padding: 4px 7px; cursor: pointer;
  }
  button.active { background: #1356ed; color: #fff; border-color: #1356ed; }
  button.danger { background: #fff0ef; border-color: #d93025; color: #a11a11; }
  .nudge, .ask {
    border-top: 1px solid #c7d4e7; padding-top: 6px; font-size: 12px;
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
  }
  .nudge-text { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ask input {
    flex: 1; border: 1.2px solid #10254c; border-radius: 8px; padding: 5px 8px;
    font: inherit; font-size: 12px; background: #fff; color: #10254c;
  }
</style>
</head>
<body>
  <div id="pill" class="pill">
    <div class="bar">
      <div class="meta" id="drag">
        <span id="dot" class="dot"></span>
        <span id="label" class="title">The Museion</span>
        <span id="clock">00:00 · P0</span>
      </div>
      <div class="btns">
        <button id="btnCap" title="截图 ⌥⇧S">截页</button>
        <button id="btnChap" title="换章 ⌥⇧C">分章</button>
        <button id="btnFreeze" title="冻结 ⌥⇧F">冻结</button>
        <button id="btnStar" title="标星 ⌥⇧Q">★</button>
        <button id="btnAsk" title="秒问 ⌥⇧A">问</button>
        <button id="btnOpen" title="打开主工作台">打开</button>
        <button id="btnStop" class="danger" title="停止采集">停</button>
      </div>
    </div>
    <div id="nudge" class="nudge" style="display:none">
      <span id="nudgeText" class="nudge-text"></span>
      <button id="btnCopyNudge">复制</button>
      <button id="btnDismissNudge">略过</button>
    </div>
    <div id="askBox" class="ask" style="display:none">
      <input id="askInput" placeholder="追问当前页或整场会议..." />
      <button id="btnSendAsk" class="active">发送</button>
    </div>
  </div>
<script>
  const token = new URLSearchParams(location.search).get("token");
  const pill = document.getElementById("pill");
  const askBox = document.getElementById("askBox");
  const askInput = document.getElementById("askInput");
  const nudgeEl = document.getElementById("nudge");
  let state = null;

  async function act(action, payload) {
    await fetch("/action?token=" + encodeURIComponent(token), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, payload })
    });
    await refresh();
  }

  function updateHitRegions() {
    if (!window.codexhostWindow || !window.codexhostWindow.clickThroughSupported) return;
    const r = pill.getBoundingClientRect();
    window.codexhostWindow.setHitRegions([{
      x: Math.max(0, Math.floor(r.left)),
      y: Math.max(0, Math.floor(r.top)),
      width: Math.min(640, Math.ceil(r.width)),
      height: Math.min(640, Math.ceil(r.height))
    }]).catch(() => {});
  }

  async function refresh() {
    try {
      const res = await fetch("/state?token=" + encodeURIComponent(token));
      state = await res.json();
      const dot = document.getElementById("dot");
      dot.className = "dot" + (state.frozen ? " frozen" : "");
      document.getElementById("label").textContent = state.chapterTitle || state.title;
      const m = String(Math.floor(state.elapsedSec / 60)).padStart(2, "0");
      const s = String(state.elapsedSec % 60).padStart(2, "0");
      document.getElementById("clock").textContent = m + ":" + s + " · P" + state.pageNumber;
      const bf = document.getElementById("btnFreeze");
      bf.className = state.frozen ? "active" : "";
      bf.textContent = state.frozen ? "恢复" : "冻结";
      if (state.nudgeText) {
        nudgeEl.style.display = "flex";
        document.getElementById("nudgeText").textContent = state.nudgeText;
      } else {
        nudgeEl.style.display = "none";
      }
      updateHitRegions();
    } catch {}
  }

  document.getElementById("drag").addEventListener("pointerdown", () => {
    window.codexhostWindow?.startDragging?.();
  });
  document.getElementById("btnCap").onclick = () => act("capture_now");
  document.getElementById("btnChap").onclick = () => act("new_chapter");
  document.getElementById("btnFreeze").onclick = () => act("toggle_freeze");
  document.getElementById("btnStar").onclick = () => act("star_page");
  document.getElementById("btnAsk").onclick = () => {
    askBox.style.display = askBox.style.display === "none" ? "flex" : "none";
    if (askBox.style.display === "flex") askInput.focus();
    updateHitRegions();
  };
  document.getElementById("btnOpen").onclick = () => act("show_host");
  document.getElementById("btnStop").onclick = () => act("stop_meeting");
  document.getElementById("btnCopyNudge").onclick = () => {
    if (state?.nudgeText) navigator.clipboard?.writeText(state.nudgeText).catch(() => {});
  };
  document.getElementById("btnDismissNudge").onclick = () => {
    if (state?.nudgeArtifactId) act("dismiss_nudge", { artifactId: state.nudgeArtifactId });
  };
  document.getElementById("btnSendAsk").onclick = async () => {
    const q = askInput.value.trim();
    if (!q) return;
    askInput.value = "";
    askBox.style.display = "none";
    await act("ask", { question: q });
  };
  setInterval(refresh, 1000);
  refresh();
</script>
</body>
</html>`;
  }
}
