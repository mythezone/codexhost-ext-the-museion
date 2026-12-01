import { useEffect, useState } from "react";
import type { MeetingCard, MeetingDetail } from "../shared/types";
import type { HostApi } from "./host";
import { RpcClient, watchEvents } from "./rpc-client";

export function HudPill({ api }: { api: HostApi }) {
  const [rpc] = useState(() => new RpcClient(api.backend, api.signal));
  const [card, setCard] = useState<MeetingCard | null>(null);
  const [detail, setDetail] = useState<MeetingDetail | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [askText, setAskText] = useState("");
  const [tick, setTick] = useState(0);

  async function refresh() {
    try {
      const { meetings } = await rpc.call<{ meetings: MeetingCard[] }>("meetings/list");
      const live =
        meetings.find((m) => m.status === "live" || m.status === "frozen") ?? null;
      setCard(live);
      if (live) {
        const res = await rpc.call<{ detail: MeetingDetail }>("meetings/get", {
          meetingId: live.id,
        });
        setDetail(res.detail);
      } else {
        setDetail(null);
      }
    } catch {
      // ignore transient poll failures
    }
  }

  useEffect(() => {
    void refresh();
    watchEvents(rpc, document, api.signal, () => void refresh());
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [rpc, api.signal]);

  if (!card) return null;

  void tick;
  const elapsedSec = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(card.startedAt)) / 1000),
  );
  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const ss = String(elapsedSec % 60).padStart(2, "0");
  const chTitle =
    detail?.chapters[detail.chapters.length - 1]?.title || card.title.value;

  async function act(method: string, params: Record<string, unknown> = {}) {
    await rpc.call(method, { meetingId: card!.id, ...params });
    await refresh();
  }

  return (
    <div className="museion-widget-dock" role="region" aria-label="The Museion HUD">
      <div className="hud-row">
        <div className="hud-meta">
          <span className={`hud-dot${card.frozen ? " frozen" : ""}`} />
          <span className="hud-title">{chTitle}</span>
          <span>
            {mm}:{ss} · P{card.pageCount}
          </span>
        </div>
        <div className="hud-btns">
          <button type="button" onClick={() => act("meetings/capture-now")}>
            截页
          </button>
          <button type="button" onClick={() => act("meetings/split-chapter")}>
            分章
          </button>
          <button
            type="button"
            className={card.frozen ? "active" : ""}
            onClick={() => act("meetings/toggle-freeze")}
          >
            {card.frozen ? "恢复" : "冻结"}
          </button>
          <button
            type="button"
            className={askOpen ? "active" : ""}
            onClick={() => setAskOpen((v) => !v)}
          >
            问
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => act("meetings/stop-capture", { generateReport: true })}
          >
            停
          </button>
        </div>
      </div>

      {detail?.activeNudge && (
        <div className="hud-nudge">
          <span title={detail.activeNudge.body}>{detail.activeNudge.body}</span>
          <button
            type="button"
            onClick={() =>
              navigator.clipboard?.writeText(detail.activeNudge!.body).catch(() => {})
            }
          >
            复制
          </button>
          <button
            type="button"
            onClick={() =>
              act("meetings/update-artifact", {
                artifactId: detail.activeNudge!.id,
                status: "dismissed",
              })
            }
          >
            略过
          </button>
        </div>
      )}

      {askOpen && (
        <form
          className="hud-ask"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!askText.trim()) return;
            const latestPage = detail?.pages[detail.pages.length - 1];
            const q = askText.trim();
            setAskText("");
            setAskOpen(false);
            await act("meetings/ask", {
              scope: latestPage ? "page" : "meeting",
              scopeId: latestPage?.id,
              question: q,
            });
          }}
        >
          <input
            value={askText}
            onChange={(e) => setAskText(e.target.value)}
            placeholder="追问当前页或会议内容…"
            autoFocus
          />
          <button type="submit" className="primary">
            发送
          </button>
        </form>
      )}
    </div>
  );
}
