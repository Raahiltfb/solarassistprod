"use client";

import { useEffect } from "react";

/**
 * Ensures Chrome/Safari/Edge immediately reflect OS dark/light theme in the browser tab favicon,
 * avoiding Chromium's caching/precedence bugs with multiple static <link rel="icon"> tags.
 */
export function FaviconSync() {
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");

    const applyFavicon = (isDark: boolean) => {
      const href = isDark ? "/favicon-dark-32.png" : "/favicon-light-32.png";
      let link = document.querySelector<HTMLLinkElement>('link[data-dynamic-favicon="true"]');
      if (!link) {
        link = document.createElement("link");
        link.rel = "icon";
        link.type = "image/png";
        link.sizes = "32x32";
        link.setAttribute("data-dynamic-favicon", "true");
        document.head.appendChild(link);
      }
      link.href = href;
    };

    applyFavicon(mq.matches);
    const handler = (e: MediaQueryListEvent) => applyFavicon(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  return null;
}
