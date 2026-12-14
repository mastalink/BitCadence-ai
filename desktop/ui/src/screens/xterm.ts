/** xterm.js, set up to run under the desktop's content security policy. */
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

/**
 * The policy refuses inline `<style>` elements, which xterm creates while opening. Give it inert elements
 * instead and mirror their text into constructed style sheets, which the policy allows. The policy itself
 * stays as strict as before. Returns a function that removes the sheets.
 */
function withoutStyleElements(open: () => void) {
  const create = document.createElement;
  const inert: HTMLElement[] = [];
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    if (tag !== "style") return create.call(document, tag, options);
    const element = create.call(document, "xterm-style");
    element.hidden = true;
    inert.push(element);
    return element;
  }) as typeof document.createElement;
  try {
    open();
  } finally {
    document.createElement = create;
  }
  const mirrors = inert.map((element) => {
    const sheet = new CSSStyleSheet();
    const copy = () => sheet.replaceSync(element.textContent ?? "");
    const observer = new MutationObserver(copy);
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    copy();
    return { sheet, observer };
  });
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...mirrors.map((mirror) => mirror.sheet)];
  return () => {
    mirrors.forEach((mirror) => mirror.observer.disconnect());
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (sheet) => !mirrors.some((mirror) => mirror.sheet === sheet),
    );
  };
}

/** `leave` runs for Ctrl+Shift+M, the keyboard's way out of a terminal that takes every other key. */
export function createTerminal(host: HTMLElement, leave: () => void) {
  const terminal = new Terminal({
    fontFamily: "Consolas, monospace",
    fontSize: 13,
    scrollback: 2000,
    theme: { background: "#101216", foreground: "#e6e6e6" },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.isComposing || event.altKey || event.metaKey || !(event.ctrlKey && event.shiftKey && event.code === "KeyM")) return true;
    event.preventDefault();
    if (event.type === "keydown") leave();
    return false;
  });
  const removeStyles = withoutStyleElements(() => terminal.open(host));
  try {
    // Drawing on a canvas needs no per-cell inline styles. Without WebGL the DOM renderer stays.
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    terminal.loadAddon(webgl);
  } catch (error) {
    console.warn("Terminal is drawing without WebGL", error);
  }
  fit.fit();
  return {
    terminal,
    fit: () => fit.fit(),
    dispose() {
      terminal.dispose();
      removeStyles();
    },
  };
}
