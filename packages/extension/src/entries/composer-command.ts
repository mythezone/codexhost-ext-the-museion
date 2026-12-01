import {
  extractMuseionCommandPrefix,
  parseMuseionCommand,
} from "../shared/command";

const composer = "[data-codex-composer-root],[data-composer-card]";
const editable =
  'textarea,.ProseMirror[contenteditable="true"],[contenteditable="true"][role="textbox"],[contenteditable="true"]';
const ownSurface =
  "[data-museion-owned],[data-museion-web-workspace],[data-cx-host-widget],[data-host-extension-page]";
const nonSendControl =
  /\b(?:cancel|stop|abort|attach|upload|file|image|photo|voice|mic|audio|record|clear|close|remove|delete|emoji|mention|slash|mode|model|thinking|settings)\b|取消|停止|附件|上传|图片|语音|清除|关闭|删除|模型|设置/i;
const sendControl = /\b(?:send|submit)\b|发送|提交/i;

export type MuseionLaunch = {
  prompt: string;
  custom: boolean;
  immediate?: boolean;
  presetId?: string;
  mic?: boolean;
  keepAudio?: boolean;
};

export type MuseionCommandOptions = {
  mount?: (node: HTMLElement) => void;
};

function targetElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  return target instanceof Node ? target.parentElement : null;
}

function cleanText(raw: string): string {
  return raw.replace(/\u200B/g, "").replace(/\u00A0/g, " ");
}

export function installMuseionCommand(
  launch: (command: MuseionLaunch) => void,
  label: (hasTopic: boolean) => string,
  options: MuseionCommandOptions = {},
) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.museionCommand = "";
  let source: HTMLElement | undefined;
  let composing = false;
  let frame = 0;

  function editorOf(target: EventTarget | null): HTMLElement | undefined {
    const el = targetElement(target);
    if (!el || el.closest(ownSurface)) return;
    const editor = el.closest<HTMLElement>(editable);
    if (!editor || editor.closest(ownSurface)) return;
    const inComposer =
      Boolean(editor.closest(composer)) || editor.classList.contains("ProseMirror");
    if (!inComposer) return;
    if (editor.querySelector("img")) return;
    return editor;
  }

  function composerHostOf(editor: HTMLElement): HTMLElement {
    return editor.closest<HTMLElement>(composer) ?? editor.parentElement ?? editor;
  }

  function draft(editor: HTMLElement) {
    if (editor instanceof HTMLTextAreaElement) return cleanText(editor.value);
    const raw = cleanText(editor.textContent ?? "");
    if (!raw.includes("/") && !raw.includes("／")) return "";
    return cleanText(editor.innerText || raw);
  }

  function position() {
    if (!source || !button.isConnected) return;
    const host = composerHostOf(source);
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const width = button.getBoundingClientRect().width || 220;
    const height = button.getBoundingClientRect().height || 32;
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const top =
      rect.top >= height + 10
        ? rect.top - height - 6
        : Math.min(vh - height - 8, rect.bottom + 6);
    button.style.left = `${Math.round(left)}px`;
    button.style.top = `${Math.max(8, Math.round(top))}px`;
  }

  function hide() {
    button.remove();
    source = undefined;
  }

  function suggest(editor?: HTMLElement) {
    if (!editor || !editor.isConnected || composing) return hide();
    const raw = draft(editor);
    if (!raw.trim()) return hide();
    const parsed = parseMuseionCommand(raw);
    const prefix = extractMuseionCommandPrefix(raw);
    if (!parsed && !prefix) return hide();
    source = editor;
    const hasTopic = Boolean(parsed?.prompt || prefix?.prompt);
    button.textContent = "/museion · " + label(hasTopic);
    if (!button.isConnected) {
      if (options.mount) options.mount(button);
      else document.body.append(button);
    }
    position();
  }

  function refresh(event: Event) {
    if (event.target !== button) {
      suggest(editorOf(event.target) ?? editorOf(document.activeElement));
    }
  }

  function beforeInput(event: Event) {
    const editor = editorOf(event.target);
    if (!editor) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (
        editor.isConnected &&
        (document.activeElement === editor ||
          (document.activeElement instanceof Node &&
            editor.contains(document.activeElement)))
      ) {
        suggest(editor);
      }
    });
  }

  function replaceDraft(editor: HTMLElement, nextValue: string) {
    editor.focus({ preventScroll: true });
    if (editor instanceof HTMLTextAreaElement) {
      const proto = editor.ownerDocument.defaultView?.HTMLTextAreaElement.prototype;
      const setter = proto
        ? Object.getOwnPropertyDescriptor(proto, "value")?.set
        : undefined;
      if (setter) setter.call(editor, nextValue);
      else editor.value = nextValue;
      editor.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      return;
    }
    editor.textContent = nextValue;
    editor.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }

  function run(event: Event, editor?: HTMLElement, allowPrefix = false) {
    if (!editor || !editor.isConnected || composing) return;
    const text = draft(editor);
    const parsed = parseMuseionCommand(text);
    const prefix = allowPrefix ? extractMuseionCommandPrefix(text) : null;
    if (!parsed && !prefix) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      replaceDraft(editor, "");
    } catch {
      // ignore editor quirk
    }
    hide();
    launch({
      prompt: parsed ? parsed.prompt : (prefix?.prompt ?? ""),
      custom: parsed?.custom ?? false,
      ...(parsed?.immediate ? { immediate: true } : {}),
      ...(parsed?.presetId ? { presetId: parsed.presetId } : {}),
      ...(parsed?.mic ? { mic: true } : {}),
      ...(parsed?.keepAudio ? { keepAudio: true } : {}),
    });
  }

  function key(event: KeyboardEvent) {
    if (event.key === "Escape") {
      hide();
      return;
    }
    const editor = editorOf(event.target) ?? editorOf(document.activeElement);
    if (!editor || composing) return;
    if (
      event.key === "Tab" &&
      !event.isComposing &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      const text = draft(editor);
      const prefix = extractMuseionCommandPrefix(text);
      if (prefix) {
        const normalized = prefix.token.replace(/^／/, "/").toLowerCase();
        if (
          normalized !== "/museion" &&
          (prefix.position === "leading" || normalized.length >= 2)
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          const completed =
            prefix.position === "leading"
              ? "/museion "
              : text.slice(0, prefix.start) + "/museion";
          replaceDraft(editor, completed);
          suggest(editor);
        }
      }
      return;
    }
    if (
      event.key === "Enter" &&
      !event.isComposing &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      run(event, editor);
    }
  }

  function send(event: Event) {
    const target = targetElement(event.target);
    if (!target || target.closest(ownSurface)) return;
    const host = target.closest(composer);
    if (!host) return;
    if (event.type === "click") {
      const btn = target.closest("button");
      if (!btn || btn === button) return;
      const labels = [btn.getAttribute("aria-label") || "", btn.title || ""].join(" ");
      if (nonSendControl.test(labels) || (!btn.matches('[type="submit"]') && !sendControl.test(labels))) return;
    }
    const editor = editorOf(host.querySelector(editable)) ?? source;
    run(event, editor);
  }

  const begin = (e: CompositionEvent) => {
    if (editorOf(e.target)) {
      composing = true;
      hide();
    }
  };
  const end = (e: CompositionEvent) => {
    composing = false;
    refresh(e);
  };
  const reposition = () => position();

  button.addEventListener("mousedown", (e) => e.preventDefault());
  button.onclick = (e) => run(e, source, true);

  window.addEventListener("beforeinput", beforeInput, true);
  window.addEventListener("input", refresh, true);
  window.addEventListener("focusin", refresh, true);
  window.addEventListener("compositionstart", begin, true);
  window.addEventListener("compositionend", end, true);
  window.addEventListener("keydown", key, true);
  window.addEventListener("click", send, true);
  window.addEventListener("submit", send, true);
  window.addEventListener("resize", reposition, { passive: true });
  window.addEventListener("scroll", reposition, { capture: true, passive: true });

  const dispose = () => {
    hide();
    cancelAnimationFrame(frame);
    window.removeEventListener("beforeinput", beforeInput, true);
    window.removeEventListener("input", refresh, true);
    window.removeEventListener("focusin", refresh, true);
    window.removeEventListener("compositionstart", begin, true);
    window.removeEventListener("compositionend", end, true);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("click", send, true);
    window.removeEventListener("submit", send, true);
    window.removeEventListener("resize", reposition);
    window.removeEventListener("scroll", reposition, true);
  };
  return Object.assign(dispose, {
    refreshLabel: () => {
      if (source) suggest(source);
    },
  });
}
