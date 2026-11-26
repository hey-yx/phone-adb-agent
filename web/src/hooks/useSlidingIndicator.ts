import { useLayoutEffect, useRef } from "react";

/**
 * Measures the active tab element and updates a sliding indicator bar's
 * translateX and width. Snaps without animation on initial mount, when
 * becoming visible from `hidden`, on resize, or when deps (e.g. count badges)
 * change; animates only on activeKey switches while already visible.
 */
export function useSlidingIndicator<K extends string>(
  activeKey: K,
  visible = true,
  deps: ReadonlyArray<unknown> = [],
) {
  const listRef = useRef<HTMLElement | null>(null);
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const itemRefs = useRef<Partial<Record<K, HTMLButtonElement | null>>>({});
  const prevKeyRef = useRef<K>(activeKey);
  const wasVisibleRef = useRef(false);

  const applyGeometry = (animate: boolean) => {
    const tab = itemRefs.current[activeKey];
    const indicator = indicatorRef.current;
    if (!tab || !indicator) return;

    const left = tab.offsetLeft;
    const width = tab.offsetWidth;

    if (!animate) {
      const prevTransition = indicator.style.transition;
      indicator.style.transition = "none";
      indicator.style.transform = `translateX(${left}px) scaleX(${width})`;
      void indicator.offsetWidth;
      indicator.style.transition = prevTransition;
    } else {
      indicator.style.transform = `translateX(${left}px) scaleX(${width})`;
    }
  };

  useLayoutEffect(() => {
    if (!visible) {
      wasVisibleRef.current = false;
      return;
    }

    const shouldAnimate = wasVisibleRef.current && prevKeyRef.current !== activeKey;
    prevKeyRef.current = activeKey;
    wasVisibleRef.current = true;
    applyGeometry(shouldAnimate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, visible, ...deps]);

  useLayoutEffect(() => {
    if (!visible) return;
    const snap = () => applyGeometry(false);
    window.addEventListener("resize", snap);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && listRef.current) {
      observer = new ResizeObserver(snap);
      observer.observe(listRef.current);
      const tab = itemRefs.current[activeKey];
      if (tab) observer.observe(tab);
    }

    return () => {
      window.removeEventListener("resize", snap);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, visible]);

  return { listRef, indicatorRef, itemRefs };
}
