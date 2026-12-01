import { installMuseionCommand } from "./composer-command";
import { listenAppearance, mountWorkspace, resolveLocale, translate } from "./page";
import type { HostApi } from "../frontend/host";

type Panel = {
  id: string;
  title: { en: string; "zh-CN": string };
  placement: "main";
  render: (root: HTMLElement, signal: AbortSignal) => () => void;
};

export async function activate(
  api: HostApi & {
    dom?: {
      mount(
        parent: HTMLElement,
      ): { container: HTMLElement; dispose(): void } | undefined;
    };
    panels: { register: (panel: Panel) => () => void };
    track: (fn: () => void) => void;
  },
) {
  const active = new Set<() => void>();
  const unregister = api.panels.register({
    id: "the-museion",
    title: { en: "The Museion", "zh-CN": "缪斯殿" },
    placement: "main",
    render(root, signal) {
      const unmount = mountWorkspace(root, api, {}, signal);
      function close() {
        unmount();
        active.delete(close);
        signal.removeEventListener("abort", close);
      }
      if (!signal.aborted) {
        active.add(close);
        signal.addEventListener("abort", close, { once: true });
      }
      return close;
    },
  });

  let closeCommand: (() => void) | undefined;
  let commandContainer: HTMLElement | undefined;
  let hostLocale = api.locale || "en";
  let preference: unknown = "auto";

  const offCommand =
    api.dom &&
    installMuseionCommand(
      (cmd) => {
        const initial = {
          newMeeting: true,
          initialPrompt: cmd.prompt,
          presetId: cmd.presetId,
          mic: cmd.mic,
          keepAudio: cmd.keepAudio,
        };
        if (closeCommand && commandContainer) {
          commandContainer.dispatchEvent(
            new CustomEvent("museion:navigate", { detail: initial }),
          );
          return;
        }
        const mount = api.dom!.mount(document.body);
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
    );

  const offAppearance =
    offCommand &&
    listenAppearance(api, document, (lang) => {
      hostLocale = lang;
      offCommand.refreshLabel();
    });

  let disposed = false;
  let settingsChanged = false;
  function applySettings(s: Record<string, unknown>) {
    preference = s.language;
    offCommand?.refreshLabel();
  }
  const offSettings =
    offCommand &&
    api.storage.onChange((s) => {
      settingsChanged = true;
      applySettings(s);
    });
  if (offCommand) {
    void api.storage
      .get()
      .then((s) => {
        if (!settingsChanged && !disposed) applySettings(s);
      })
      .catch(() => {});
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const close of active) close();
    offAppearance?.();
    offSettings?.();
    offCommand?.();
    closeCommand?.();
    unregister();
  }

  api.track(dispose);
  api.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
