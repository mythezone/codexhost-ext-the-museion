import { installMuseionCommand } from "./composer-command";
import { listenAppearance, mountWorkspace, resolveLocale, translate } from "./page";
import { createRightSidebarBridge, type NativeRightSidebarApi } from "./right-sidebar";
import type { Destination, HostApi } from "../frontend/host";

const RIGHT_SIDEBAR_TAB_ID = "the-museion";

function resolveIconUrl(api: HostApi): string | undefined {
  if (typeof api.assets?.url !== "function") return undefined;
  try {
    const url = api.assets.url("assets/icon.png");
    return typeof url === "string" && url.trim() ? url : undefined;
  } catch {
    return undefined;
  }
}

function toDestination(params: unknown): Destination | undefined {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return undefined;
  }
  return params as Destination;
}

export async function activate(
  api: HostApi & {
    dom?: {
      mount(
        parent: HTMLElement,
        position?: "append" | "prepend",
      ): { container: HTMLElement; dispose(): void } | undefined;
    };
    rightSidebar?: NativeRightSidebarApi;
    track: (fn: () => void) => void;
  },
) {
  const active = new Set<() => void>();
  let hostLocale =
    api.locale ||
    (typeof document !== "undefined" ? document.documentElement.lang : "") ||
    "en";
  let preference: unknown = "auto";

  const rightSidebarBridge = createRightSidebarBridge({
    id: RIGHT_SIDEBAR_TAB_ID,
    classPrefix: "museion",
    title: { en: "The Museion", "zh-CN": "缪斯殿" },
    description: {
      en: "Silent meeting & lecture companion with slide capture and multi-agent notes",
      "zh-CN": "无感旁路会议与听课助手，实时幻灯片采集与多席位笔记",
    },
    iconUrl: resolveIconUrl(api),
    signal: api.signal,
    locale: () => resolveLocale(hostLocale, preference),
    dom: api.dom,
    rightSidebar: api.rightSidebar,
    render(root, ctx) {
      const unmount = mountWorkspace(
        root,
        api,
        {
          initial: toDestination(ctx.params),
          scrollContainer: "self",
        },
        ctx.signal,
      );
      const offParams = ctx.onParamsChange((nextParams) => {
        const dest = toDestination(nextParams);
        if (dest) {
          root.dispatchEvent(
            new CustomEvent("museion:navigate", { detail: dest }),
          );
        }
      });
      function close() {
        offParams();
        unmount();
        active.delete(close);
        ctx.signal.removeEventListener("abort", close);
      }
      if (!ctx.signal.aborted) {
        active.add(close);
        ctx.signal.addEventListener("abort", close, { once: true });
      }
      return close;
    },
  });

  let closeCommand: (() => void) | undefined;
  let commandContainer: HTMLElement | undefined;

  const offCommand =
    typeof document !== "undefined" && (api.dom || api.rightSidebar)
      ? installMuseionCommand(
          (cmd) => {
            const initial: Destination = {
              newMeeting: true,
              initialPrompt: cmd.prompt,
              presetId: cmd.presetId,
              mic: cmd.mic,
              keepAudio: cmd.keepAudio,
            };
            if (rightSidebarBridge.open(initial)) {
              return;
            }
            if (closeCommand && commandContainer) {
              commandContainer.dispatchEvent(
                new CustomEvent("museion:navigate", { detail: initial }),
              );
              return;
            }
            const mount = api.dom?.mount(document.body);
            if (!mount) return;
            mount.container.dataset.museionWebWorkspace = "";
            const close = () => {
              unmount();
              mount.dispose();
              closeCommand = undefined;
              commandContainer = undefined;
            };
            const unmount = mountWorkspace(mount.container, api, {
              initial,
              close,
            });
            closeCommand = close;
            commandContainer = mount.container;
          },
          (hasTopic) =>
            translate(
              resolveLocale(hostLocale, preference),
              hasTopic ? "Start meeting note" : "Open The Museion",
              hasTopic ? "开启缪斯殿旁听" : "打开缪斯殿",
            ),
        )
      : undefined;

  const offAppearance =
    typeof document !== "undefined"
      ? listenAppearance(api, document, (lang) => {
          hostLocale = lang;
          offCommand?.refreshLabel();
        })
      : undefined;

  let disposed = false;
  let settingsChanged = false;
  function applySettings(s: Record<string, unknown>) {
    preference = s.language;
    offCommand?.refreshLabel();
  }
  const offSettings = api.storage.onChange((s) => {
    settingsChanged = true;
    applySettings(s);
  });
  void api.storage
    .get()
    .then((s) => {
      if (!settingsChanged && !disposed) applySettings(s);
    })
    .catch(() => {});

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const close of active) close();
    offAppearance?.();
    offSettings();
    offCommand?.();
    closeCommand?.();
    rightSidebarBridge.dispose();
    api.signal.removeEventListener("abort", dispose);
  }

  api.track(dispose);
  api.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
