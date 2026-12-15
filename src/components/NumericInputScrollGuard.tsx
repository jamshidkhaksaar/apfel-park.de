"use client";

import { useEffect } from "react";

import { shouldBlockNumberWheel } from "@/lib/numeric-input";

/**
 * Prevents accidental mouse-wheel / trackpad value mutations on any focused
 * <input type="number"> anywhere in the app by blurring the active number
 * input on wheel events so the page scrolls safely instead.
 */
export default function NumericInputScrollGuard() {
  useEffect(() => {
    const handleWheel = (event: WheelEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const target = event.target as HTMLElement | null;
      if (
        shouldBlockNumberWheel(
          active as { tagName?: string; type?: string } | null,
          target as { tagName?: string; type?: string } | null,
        ) &&
        active &&
        typeof active.blur === "function"
      ) {
        active.blur();
      }
    };
    document.addEventListener("wheel", handleWheel, { capture: true, passive: true });
    return () => {
      document.removeEventListener("wheel", handleWheel, { capture: true });
    };
  }, []);

  return null;
}
