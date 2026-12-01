import { createRoot } from "react-dom/client";
import { HudPill } from "../frontend/HudPill";
import type { HostApi } from "../frontend/host";

export async function mount(root: HTMLElement, api: HostApi) {
  const reactRoot = createRoot(root);
  reactRoot.render(<HudPill api={api} />);
  return () => {
    reactRoot.unmount();
    root.replaceChildren();
  };
}
