import { useEffect, useRef } from "react";

/**
 * Moves focus to the first heading inside the returned ref whenever `key`
 * changes, so a screen reader announces the new step and a keyboard user
 * continues from it instead of from the button that vanished (WCAG 2.4.3,
 * 4.1.3). Without a heading it focuses the container itself.
 *
 * By default nothing moves on the first render, so a page load leaves focus
 * at the top of the page; `onMount` is for content that only appears as the
 * result of an action (a confirmation, a panel being opened). Comparing keys
 * rather than counting renders keeps React's double-run of effects in
 * development from stealing focus on load.
 */
export function useFocusOnChange<T extends HTMLElement = HTMLDivElement>(
  key: unknown,
  { onMount = false, preventScroll = false }: { onMount?: boolean; preventScroll?: boolean } = {},
) {
  const ref = useRef<T>(null);
  const seen = useRef<{ key: unknown } | null>(onMount ? null : { key });
  useEffect(() => {
    if (seen.current && Object.is(seen.current.key, key)) return;
    seen.current = { key };
    const root = ref.current;
    if (!root) return;
    const target = focusTarget(root);
    target.focus({ preventScroll });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new key moves focus
  }, [key]);
  return ref;
}

/** The first heading in `root`, a styled `role="heading"` included, made focusable; else `root`. */
export function focusTarget(root: HTMLElement): HTMLElement {
  const target = root.querySelector<HTMLElement>("h1, h2, h3, [role=heading]") ?? root;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  return target;
}
