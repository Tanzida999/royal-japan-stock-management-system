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
