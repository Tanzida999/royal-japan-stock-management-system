import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useRouter } from "@tanstack/react-router";

/**
 * "Back" = one step back, like the phone's back button. Only when there is no earlier page in this tab
 * (opened from a link / bookmark) does it go to the fallback page.
 */
export function useGoBack(fallback: string) {
  const router = useRouter();
  return useCallback(() => {
    if (router.history.canGoBack()) router.history.back();
    else void router.navigate({ to: fallback });
  }, [router, fallback]);
}

/**
 * useState that survives leaving the page and coming back in the same browser tab (sessionStorage),
 * so a list keeps its search / filters when staff open a phone and press Back.
 */
export function useSessionState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const storageKey = `rj-ui:${key}`;
  const [value, setValue] = useState<T>(() => {
    if (typeof window === "undefined") return initial;
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      return raw == null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      /* private mode / full storage: the filter just isn't remembered */
    }
  }, [storageKey, value]);
  return [value, setValue];
}

// true right after a Back/Forward (our ← Back button or the phone/browser back button)
let cameBack = false;
if (typeof window !== "undefined") window.addEventListener("popstate", () => (cameBack = true));

/**
 * Remember how far down a list page was scrolled (this tab only) and scroll back there once the
 * list has loaded (`ready`), so Back from a phone lands on the same row.
 */
export function useKeepScroll(key: string, ready: boolean) {
  const storageKey = `rj-scroll:${key}`;
  useEffect(() => {
    const save = () => {
      try {
        window.sessionStorage.setItem(storageKey, String(window.scrollY));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("scroll", save, { passive: true });
    return () => window.removeEventListener("scroll", save);
  }, [storageKey]);
  useEffect(() => {
    if (!ready) return;
    if (!cameBack) return; // opened from the menu: start at the top
    cameBack = false;
    let y = 0;
    try {
      y = Number(window.sessionStorage.getItem(storageKey) ?? 0);
    } catch {
      /* ignore */
    }
    if (y > 0) requestAnimationFrame(() => window.scrollTo(0, y));
    // only once per visit, when the list first appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
}
