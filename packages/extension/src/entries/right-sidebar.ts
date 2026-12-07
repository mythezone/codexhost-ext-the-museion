export type LocalizedText = { en: string; "zh-CN": string };
export type Mount = { container: HTMLElement; dispose(): void };

export interface RightSidebarTabContext {
  readonly signal: AbortSignal;
  readonly tabId: string;
  readonly sessionId: string;
  readonly params?: unknown;
  onParamsChange?(listener: (params: unknown) => void): () => void;
  setTitle(title: string | LocalizedText | null): void;
  close(): void;
}

export interface NativeRightSidebarApi {
  registerTab(tab: {
    id: string;
    title: LocalizedText;
    description?: LocalizedText;
    icon?: string;
    multiple?: boolean;
    keepMounted?: boolean;
    showInGuide?: boolean;
    pinInStrip?: boolean;
    render: (container: HTMLElement, context: RightSidebarTabContext) => void | (() => void);
  }): () => void;
  openTab(id: string, options?: { params?: unknown; revealIfOpened?: boolean }): boolean;
  toggleTab(id: string, options?: { params?: unknown; revealIfOpened?: boolean }): boolean;
}

export interface RightSidebarBridgeOptions {
  readonly id: string;
  readonly classPrefix: string;
  readonly title: LocalizedText;
  readonly description: LocalizedText;
  readonly iconUrl?: string;
  readonly signal: AbortSignal;
  readonly locale: () => string;
  readonly dom?: { mount(parent: HTMLElement, position?: "append" | "prepend"): Mount | undefined };
  readonly rightSidebar?: NativeRightSidebarApi;
  readonly render: (
    container: HTMLElement,
    ctx: {
      signal: AbortSignal;
      params?: unknown;
      onParamsChange: (listener: (params: unknown) => void) => () => void;
      close: () => void;
    },
  ) => void | (() => void);
}

export interface RightSidebarBridgeHandle {
  readonly mode: "native" | "dom";
  open(params?: unknown): boolean;
  dispose(): void;
}

const ACTIVATE_EVENT = "cx-ext-right-panel:activate";

function pickText(text: LocalizedText, locale: string): string {
  return /^zh/i.test(locale) ? text["zh-CN"] : text.en;
}

function isHiddenSession(el: Element): boolean {
  return Boolean(el.closest("[hidden]"));
}

function findActiveRightPanel(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const openPanels = document.querySelectorAll<HTMLElement>(
    "[data-sidebar-right-panel][data-sidebar-right-open]",
  );
  for (const panel of openPanels) {
    if (!isHiddenSession(panel)) return panel;
  }
  return null;
}

function findVisibleExpandButton(): HTMLButtonElement | null {
  if (typeof document === "undefined") return null;
  const buttons = document.querySelectorAll<HTMLButtonElement>("[data-sidebar-right-expand]");
  for (const btn of buttons) {
    if (!btn.disabled && !isHiddenSession(btn)) return btn;
  }
  return null;
}

export function createRightSidebarBridge(options: RightSidebarBridgeOptions): RightSidebarBridgeHandle {
  const { id, classPrefix, title, description, iconUrl, signal, locale, dom, rightSidebar, render } = options;

  if (rightSidebar) {
    const disposeNative = rightSidebar.registerTab({
      id,
      title,
      description,
      ...(iconUrl ? { icon: iconUrl } : {}),
      showInGuide: true,
      pinInStrip: true,
      render(container, ctx) {
        return render(container, {
          signal: ctx.signal,
          params: ctx.params,
          onParamsChange: (listener) => ctx.onParamsChange?.(listener) ?? (() => {}),
          close: () => ctx.close(),
        });
      },
    });
    return {
      mode: "native",
      open(params?: unknown) {
        return rightSidebar.openTab(id, params === undefined ? undefined : { params });
      },
      dispose() {
        disposeNative();
      },
    };
  }

  const life = new AbortController();
  const guideMounts = new Map<HTMLElement, Mount>();
  let activePanel: HTMLElement | undefined;
  let surfaceMount: Mount | undefined;
  let surfaceCtrl: AbortController | undefined;
  let surfaceUnmount: (() => void) | undefined;
  let panelAttrObserver: MutationObserver | undefined;
  const paramsListeners = new Set<(params: unknown) => void>();

  function closeSurface() {
    panelAttrObserver?.disconnect();
    panelAttrObserver = undefined;
    paramsListeners.clear();
    if (surfaceCtrl && !surfaceCtrl.signal.aborted) surfaceCtrl.abort();
    surfaceCtrl = undefined;
    try {
      surfaceUnmount?.();
    } catch {
      // Ignore cleanup errors from extension unmount.
    }
    surfaceUnmount = undefined;
    surfaceMount?.dispose();
    surfaceMount = undefined;
    activePanel = undefined;
  }

  function buildIcon(size: number): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = `${classPrefix}-rs-icon`;
    if (iconUrl) {
      const img = document.createElement("img");
      img.src = iconUrl;
      img.width = size;
      img.height = size;
      img.alt = "";
      img.draggable = false;
      wrap.append(img);
    }
    return wrap;
  }

  function mountSurfaceInPanel(panel: HTMLElement, params?: unknown): boolean {
    if (!dom || signal.aborted || life.signal.aborted) return false;
    if (activePanel === panel && surfaceMount?.container.isConnected) {
      if (params !== undefined) {
        for (const listener of [...paramsListeners]) listener(params);
      }
      return true;
    }
    closeSurface();
    document.defaultView?.dispatchEvent(new CustomEvent(ACTIVATE_EVENT, { detail: { id } }));

    const mounted = dom.mount(panel, "append");
    if (!mounted) return false;
    activePanel = panel;
    surfaceMount = mounted;
    mounted.container.className = `${classPrefix}-rs-surface`;
    mounted.container.dataset.cxExtRsSurface = id;

    const header = document.createElement("div");
    header.className = `${classPrefix}-rs-header`;
    const identity = document.createElement("div");
    identity.className = `${classPrefix}-rs-identity`;
    const titleEl = document.createElement("span");
    titleEl.className = `${classPrefix}-rs-title`;
    titleEl.textContent = pickText(title, locale());
    identity.append(buildIcon(16), titleEl);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = `${classPrefix}-rs-close`;
    const closeLabel = /^zh/i.test(locale()) ? "关闭" : "Close";
    closeBtn.setAttribute("aria-label", closeLabel);
    closeBtn.title = closeLabel;
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", closeSurface, { signal: life.signal });
    header.append(identity, closeBtn);

    const body = document.createElement("div");
    body.className = `${classPrefix}-rs-body`;
    mounted.container.append(header, body);

    const ctrl = new AbortController();
    surfaceCtrl = ctrl;
    const unmount = render(body, {
      signal: ctrl.signal,
      params,
      onParamsChange: (listener) => {
        paramsListeners.add(listener);
        return () => paramsListeners.delete(listener);
      },
      close: closeSurface,
    });
    if (typeof unmount === "function") surfaceUnmount = unmount;

    panelAttrObserver = new MutationObserver(() => {
      if (!panel.isConnected || !panel.hasAttribute("data-sidebar-right-open") || isHiddenSession(panel)) {
        closeSurface();
      }
    });
    panelAttrObserver.observe(panel, { attributes: true, attributeFilter: ["data-sidebar-right-open"] });
    return true;
  }

  function openInSidebar(params?: unknown): boolean {
    if (signal.aborted || life.signal.aborted || !dom) return false;
    const panel = findActiveRightPanel();
    if (panel) return mountSurfaceInPanel(panel, params);

    const expandBtn = findVisibleExpandButton();
    if (!expandBtn) return false;
    expandBtn.click();
    let tries = 0;
    const waitOpen = () => {
      if (signal.aborted || life.signal.aborted) return;
      const opened = findActiveRightPanel();
      if (opened) {
        mountSurfaceInPanel(opened, params);
        return;
      }
      if (++tries < 20) {
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(waitOpen);
        else setTimeout(waitOpen, 16);
      }
    };
    waitOpen();
    return true;
  }

  function createGuideCapsule(guide: HTMLElement): Mount | undefined {
    if (!dom) return undefined;
    const mounted = dom.mount(guide, "append");
    if (!mounted) return undefined;
    mounted.container.className = `${classPrefix}-rs-guide-cell`;
    mounted.container.dataset.cxExtRsGuideCell = id;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `${classPrefix}-rs-guide-entry`;
    btn.dataset.sidebarRightGuideEntry = `cx-ext-right-tab:${id}:${id}`;

    const textWrap = document.createElement("span");
    textWrap.className = `${classPrefix}-rs-guide-text`;
    const titleSpan = document.createElement("span");
    titleSpan.className = `${classPrefix}-rs-guide-title`;
    titleSpan.textContent = pickText(title, locale());
    const descSpan = document.createElement("span");
    descSpan.className = `${classPrefix}-rs-guide-desc`;
    descSpan.textContent = pickText(description, locale());
    textWrap.append(titleSpan, descSpan);

    btn.append(buildIcon(24), textWrap);
    btn.addEventListener("click", () => {
      const panel = guide.closest<HTMLElement>("[data-sidebar-right-panel]");
      if (panel) mountSurfaceInPanel(panel);
      else openInSidebar();
    }, { signal: life.signal });

    mounted.container.append(btn);
    return mounted;
  }

  function syncGuides() {
    if (signal.aborted || life.signal.aborted || !dom || typeof document === "undefined") return;
    const guides = new Set(document.querySelectorAll<HTMLElement>("[data-sidebar-right-guide]"));
    for (const [guide, mount] of [...guideMounts.entries()]) {
      if (!guides.has(guide) || !guide.isConnected || !mount.container.isConnected) {
        mount.dispose();
        guideMounts.delete(guide);
      }
    }
    for (const guide of guides) {
      if (guideMounts.has(guide)) continue;
      if (guide.querySelector(`[data-cx-ext-rs-guide-cell="${id}"]`)) continue;
      const mounted = createGuideCapsule(guide);
      if (mounted) guideMounts.set(guide, mounted);
    }
    if (activePanel && (!activePanel.isConnected || isHiddenSession(activePanel))) {
      closeSurface();
    }
  }

  let syncPending = false;
  function scheduleSync() {
    if (syncPending || signal.aborted || life.signal.aborted) return;
    syncPending = true;
    const run = () => {
      syncPending = false;
      syncGuides();
    };
    if (typeof queueMicrotask === "function") queueMicrotask(run);
    else Promise.resolve().then(run);
  }

  const onOtherActivate = (event: Event) => {
    const otherId = (event as CustomEvent<{ id?: string }>).detail?.id;
    if (otherId && otherId !== id) closeSurface();
  };
  const onDocumentClick = (event: Event) => {
    if (!activePanel || !(event.target instanceof Element)) return;
    const target = event.target;
    if (surfaceMount?.container.contains(target)) return;
    const strip = target.closest("[data-dockkit-strip]");
    if (strip && activePanel.contains(strip)) {
      if (target.closest("[data-sidebar-right-mode], [data-sidebar-right-toggle]")) return;
      if (target.closest("button, [role='tab']")) closeSurface();
    }
  };

  if (typeof document !== "undefined") {
    document.defaultView?.addEventListener(ACTIVATE_EVENT, onOtherActivate, { signal: life.signal });
    document.addEventListener("click", onDocumentClick, { capture: true, signal: life.signal });
  }

  const observer =
    typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.body
      ? new MutationObserver(scheduleSync)
      : undefined;
  observer?.observe(document.body, { childList: true, subtree: true });
  syncGuides();

  function dispose() {
    if (life.signal.aborted) return;
    life.abort();
    observer?.disconnect();
    closeSurface();
    for (const mount of guideMounts.values()) mount.dispose();
    guideMounts.clear();
  }
  signal.addEventListener("abort", dispose, { once: true });

  return {
    mode: "dom",
    open: openInSidebar,
    dispose,
  };
}
