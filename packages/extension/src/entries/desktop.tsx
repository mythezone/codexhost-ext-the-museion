import { resolveLocale, translate as localize } from "../shared/i18n";
import { installMuseionCommand } from "./composer-command";
import { mountWorkspace } from "../frontend/App";
import {
  listenAppearance,
  type Destination,
  type HostApi,
  type Project,
} from "../frontend/host";
import { RpcClient, watchEvents } from "../frontend/rpc-client";
import type { MeetingCard } from "../shared/types";

type Desktop = HostApi & {
  dom: {
    mount: (
      el: Element,
      parent: Element,
      position?: "prepend" | "append" | "before" | "after",
    ) => void;
  };
  sidebar: {
    observeRows: (cb: (rows: readonly unknown[]) => void) => () => void;
  };
  track: (fn: () => void) => void;
};

declare const define: (extension: {
  activate: (api: Desktop) => () => void;
}) => void;

const SIDEBAR_SCROLL_SELECTOR = "[data-app-action-sidebar-scroll]";
const NAV_RAIL_SELECTOR = "nav[data-app-navigation-rail]";
const owned = "[data-museion-owned]";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, kind: string) {
  const el = document.createElement(tag);
  el.dataset.museionOwned = kind;
  return el;
}

function icon(size = 16) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute(
    "d",
    "M3 9 12 4l9 5v2H3zm3 4h12v7H6zm2 2v3h5v-3zm-5 6h18v2H3z",
  );
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

export function activate(api: Desktop) {
  const ctrl = new AbortController();
  const rpc = new RpcClient(api.backend, ctrl.signal);
  let cards: MeetingCard[] = [];
  let known: Project[] = [];
  let hostLocale = api.locale || "en";
  let preference: unknown = "auto";
  let topVisibility: "active" | "always" | "hidden" = "active";
  let overlay: { el: HTMLElement; shadow: ShadowRoot; unmount: () => void } | null = null;
  let frame = 0;

  const l = (en: string, zh: string) =>
    localize(resolveLocale(hostLocale, preference), en, zh);

  const top = element("button", "top");
  top.type = "button";
  const topLabel = document.createElement("span");
  const topBadge = document.createElement("small");
  topBadge.hidden = true;
  top.append(icon(17), topLabel, topBadge);
  top.onclick = () => open({});

  function place() {
    if (!overlay) return;
    const sidebarEl = document.querySelector<HTMLElement>(SIDEBAR_SCROLL_SELECTOR);
    const aside = sidebarEl?.closest<HTMLElement>("aside") ?? sidebarEl;
    const rect = aside?.getBoundingClientRect();
    const left = rect && rect.width > 0 ? Math.round(rect.right) : 0;
    overlay.el.style.left = `${left}px`;
    overlay.el.style.top = "0px";
  }

  function close() {
    if (!overlay) return;
    overlay.unmount();
    overlay.el.remove();
    overlay = null;
    top.removeAttribute("aria-current");
  }

  function open(dest: Destination) {
    if (overlay) {
      const container = overlay.shadow.querySelector("div");
      container?.dispatchEvent(
        new CustomEvent("museion:navigate", { detail: dest }),
      );
      return;
    }
    const el = element("div", "overlay");
    const shadow = el.attachShadow({ mode: "open" });
    const mountRoot = document.createElement("div");
    shadow.append(mountRoot);
    api.dom.mount(el, document.body, "append");
    const unmount = mountWorkspace(
      mountRoot,
      api,
      {
        initial: dest,
        projects: () => known,
        close,
        scrollContainer: "self",
      },
      ctrl.signal,
    );
    overlay = { el, shadow, unmount };
    top.setAttribute("aria-current", "page");
    place();
  }

  function update() {
    frame = 0;
    const activeCount = cards.filter(
      (c) => c.status === "live" || c.status === "frozen",
    ).length;
    topLabel.textContent = l("The Museion", "缪斯殿");
    if (activeCount > 0) {
      topBadge.textContent = String(activeCount);
      topBadge.hidden = false;
    } else {
      topBadge.hidden = true;
    }

    const showTop =
      topVisibility === "always" || (topVisibility === "active" && activeCount > 0);
    if (!showTop) {
      top.remove();
      return;
    }

    const rail = document.querySelector<HTMLElement>(NAV_RAIL_SELECTOR);
    const scroll = document.querySelector<HTMLElement>(SIDEBAR_SCROLL_SELECTOR);
    if (rail && (!scroll || scroll.getBoundingClientRect().width === 0)) {
      top.dataset.museionCompact = "true";
      if (!rail.contains(top)) api.dom.mount(top, rail, "append");
    } else if (scroll) {
      delete top.dataset.museionCompact;
      if (!scroll.contains(top)) api.dom.mount(top, scroll, "prepend");
    }
  }

  function schedule() {
    if (!ctrl.signal.aborted && !frame) frame = requestAnimationFrame(update);
  }

  const offCommand = installMuseionCommand(
    (cmd) =>
      open({
        newMeeting: true,
        initialPrompt: cmd.prompt,
        presetId: cmd.presetId,
        mic: cmd.mic,
        keepAudio: cmd.keepAudio,
      }),
    (hasTopic) =>
      hasTopic
        ? l("Start meeting note", "开启缪斯殿旁听")
        : l("Open The Museion", "打开缪斯殿"),
    { mount: (node) => api.dom.mount(node, document.body, "append") },
  );

  const offRows = api.sidebar.observeRows(() => schedule());
  const offAppearance = listenAppearance(api, document, (loc) => {
    hostLocale = loc;
    offCommand.refreshLabel();
    schedule();
  });

  const applySettings = (s: Record<string, unknown>) => {
    preference = s.language;
    topVisibility =
      s.sidebarEntryVisibility === "always" || s.sidebarEntryVisibility === "hidden"
        ? s.sidebarEntryVisibility
        : "active";
    offCommand.refreshLabel();
    schedule();
  };
  const offSettings = api.storage.onChange(applySettings);
  void api.storage.get().then(applySettings).catch(() => {});

  function sync() {
    void rpc
      .call<{ meetings: MeetingCard[] }>("meetings/list")
      .then((res) => {
        cards = res.meetings;
        schedule();
      })
      .catch(() => {});
    void rpc
      .call<{ projects: Project[] }>("codexhost/projects")
      .then((res) => {
        known = res.projects;
      })
      .catch(() => {});
  }

  const onResize = () => {
    place();
    schedule();
  };
  window.addEventListener("resize", onResize);
  sync();
  watchEvents(rpc, document, ctrl.signal, sync);
  schedule();

  function dispose() {
    if (ctrl.signal.aborted) return;
    ctrl.abort();
    close();
    cancelAnimationFrame(frame);
    offCommand();
    offRows();
    offSettings();
    offAppearance();
    top.remove();
    document.querySelectorAll(owned).forEach((el) => el.remove());
    window.removeEventListener("resize", onResize);
    api.signal.removeEventListener("abort", dispose);
  }

  api.track(dispose);
  api.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

define({ activate });
