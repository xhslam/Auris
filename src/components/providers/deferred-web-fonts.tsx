"use client";

import { useEffect } from "react";

const FONT_URL = "https://fonts.googleapis.com/css2?family=Newsreader:ital,wght@0,300;0,400;0,500;0,600;1,400&family=Noto+Serif+SC:wght@300;400;500;600&family=Noto+Sans+SC:wght@300;400;500;600;700&family=Hanken+Grotesk:wght@400;500;600;700&display=swap";
const FONT_LINK_ID = "auris-optional-web-fonts";

export function DeferredWebFonts() {
  useEffect(() => {
    const loadFonts = () => {
      if (document.getElementById(FONT_LINK_ID)) return;
      const link = document.createElement("link");
      link.id = FONT_LINK_ID;
      link.rel = "stylesheet";
      link.href = FONT_URL;
      // After hydration the fallback fonts can already paint and accept input.
      // A slow or offline network must not become part of startup readiness.
      document.head.appendChild(link);
    };
    if (typeof window.requestIdleCallback === "function") {
      const callback = window.requestIdleCallback(loadFonts, { timeout: 1500 });
      return () => window.cancelIdleCallback(callback);
    }
    const timer = window.setTimeout(loadFonts, 250);
    return () => window.clearTimeout(timer);
  }, []);
  return null;
}
