"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

export function MaintenancePoller() {
  const pathname = usePathname();

  useEffect(() => {
    if (pathname?.startsWith("/admin") || pathname?.startsWith("/maintenance") || pathname?.startsWith("/login")) {
      return;
    }

    const checkStatus = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        const res = await fetch("/api/maintenance", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.active) {
          window.location.href = "/maintenance";
        }
      } catch {
        // ignore transient network errors
      }
    };

    const interval = setInterval(checkStatus, 30000);
    return () => clearInterval(interval);
  }, [pathname]);

  return null;
}
