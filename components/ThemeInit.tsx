"use client";

import { initTheme } from "@/lib/theme";
import { useEffect } from "react";

export function ThemeInit() {
  useEffect(() => {
    initTheme();
  }, []);
  return null;
}
