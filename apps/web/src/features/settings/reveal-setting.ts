/**
 * Lands on one setting: waits for it to be on screen, scrolls to it, focuses it
 * and marks it briefly (`[data-setting-highlight]` in globals.css).
 */

const WAIT_MS = 10_000;
const TICK_MS = 50;
const HIGHLIGHT_MS = 2_000;
const SETTLE_TICKS = 3;

/** A palette or side panel still closing would take the focus back. */
const OVERLAY = '[role="dialog"][data-state], [role="alertdialog"][data-state], [data-vaul-drawer]';

let cancelPending: (() => void) | undefined;

/** Resolves once no dialog is left, or after a second if one stays open. */
export function whenOverlaysClose(): Promise<void> {
  const deadline = Date.now() + 1_000;
  return new Promise((resolve) => {
    const tick = () => {
      if (!document.querySelector(OVERLAY) || Date.now() > deadline) resolve();
      else setTimeout(tick, TICK_MS);
    };
    setTimeout(tick, 0);
  });
}

/**
 * On screen and taken over by React. A streamed page sits hidden in the document
 * first, and touching it before hydration makes React complain.
 */
function isReady(element: HTMLElement): boolean {
  return (
    element.getClientRects().length > 0 &&
    Object.keys(element).some((key) => key.startsWith("__react"))
  );
}

function focusOn(element: HTMLElement): boolean {
  if (!element.matches("a[href], button, input, select, textarea, [tabindex]")) {
    element.tabIndex = -1;
  }
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

function land(target: HTMLElement) {
  // A control is shown with its row; a card or a group of controls as itself.
  const control = target.matches("input, button, select, textarea");
  const box = control
    ? (target.closest<HTMLElement>('[data-slot="setting-row"]') ?? target.parentElement ?? target)
    : target;
  const heading = control
    ? target
    : (target.querySelector<HTMLElement>(`[id="${target.id}-title"]`) ??
      target.querySelector<HTMLElement>("h1, h2, h3") ??
      // A card that is one switch or field.
      target.querySelector<HTMLElement>('[role="switch"], input:not([type="hidden"])'));
  box.setAttribute("data-setting-highlight", "");
  box.scrollIntoView({ block: "start" });
  // A disabled control cannot take focus; its row can.
  if (!heading || !focusOn(heading)) focusOn(box);
  setTimeout(() => box.removeAttribute("data-setting-highlight"), HIGHLIGHT_MS);
}

/**
 * `anchor` is the element's id; without one, the page's own heading. Gives up
 * after a while, or as soon as the person does something else.
 */
export function revealSetting(path: string, anchor: string) {
  cancelPending?.();
  const deadline = Date.now() + WAIT_MS;
  let timer: ReturnType<typeof setTimeout>;
  let clear = 0;
  let ready = 0;
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("keydown", stop, true);
    window.removeEventListener("wheel", stop, true);
    cancelPending = undefined;
  };
  const tick = () => {
    // Two quiet ticks in a row: a closing dialog hands focus back just after it goes.
    clear = location.pathname === path && !document.querySelector(OVERLAY) ? clear + 1 : 0;
    if (clear > 1) {
      const target = anchor
        ? document.getElementById(anchor)
        : document.querySelector<HTMLElement>("[data-settings-content] h1");
      // React claims an element a moment before it has finished with it.
      ready = target && isReady(target) ? ready + 1 : 0;
      if (target && ready > SETTLE_TICKS) {
        stop();
        land(target);
        return;
      }
      // Inside a tab that is not selected: focusing its trigger selects it.
      if (anchor) document.querySelector<HTMLElement>(`[data-reveals~="${anchor}"]`)?.focus();
    }
    if (Date.now() < deadline) timer = setTimeout(tick, TICK_MS);
    else stop();
  };
  window.addEventListener("pointerdown", stop, true);
  window.addEventListener("keydown", stop, true);
  window.addEventListener("wheel", stop, true);
  cancelPending = stop;
  timer = setTimeout(tick, TICK_MS);
}
