import { prisma } from "@/lib/prisma";

let cachedMaintenanceActive = false;
let lastMaintenanceCheck = 0;
const CACHE_TTL_MS = 10000; // 10 seconds

export function invalidateMaintenanceCache() {
  lastMaintenanceCheck = 0;
}

export async function isMaintenanceActive(): Promise<boolean> {
  const nowMs = Date.now();
  if (nowMs - lastMaintenanceCheck < CACHE_TTL_MS) {
    return cachedMaintenanceActive;
  }

  try {
    const checkPromise = (async () => {
      const activeSetting = await prisma.settings.findUnique({
        where: { key: "maintenance_active" },
      });

      if (!activeSetting || activeSetting.value !== "true") {
        return false;
      }

      const endSetting = await prisma.settings.findUnique({
        where: { key: "maintenance_end" },
      });

      if (endSetting?.value) {
        const endTime = new Date(endSetting.value);
        const now = new Date();
        if (!isNaN(endTime.getTime()) && now >= endTime) {
          return false;
        }
      }

      return true;
    })();

    const timeoutPromise = new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(cachedMaintenanceActive), 3000)
    );

    const result = await Promise.race([checkPromise, timeoutPromise]);
    cachedMaintenanceActive = result;
    lastMaintenanceCheck = Date.now();
    return result;
  } catch (error) {
    console.error("Error checking maintenance status:", error);
    return cachedMaintenanceActive;
  }
}

export async function getMaintenanceData() {
  try {
    const keys = [
      "maintenance_active",
      "maintenance_title",
      "maintenance_message",
      "maintenance_start",
      "maintenance_end",
      "maintenance_type",
      "maintenance_bg_type",
      "maintenance_bg_video",
      "maintenance_logo_url"
    ];

    const settings = await prisma.settings.findMany({
      where: { key: { in: keys } }
    });

    const data: Record<string, string> = {
      maintenance_active: "false",
      maintenance_title: "Mohon Maaf",
      maintenance_message: "Dashboard sedang tidak dapat diakses.",
      maintenance_start: "",
      maintenance_end: "",
      maintenance_type: "system",
      maintenance_bg_type: "gradient",
      maintenance_bg_video: "",
      maintenance_logo_url: ""
    };

    settings.forEach((s) => {
      data[s.key] = s.value;
    });

    cachedMaintenanceActive = data.maintenance_active === "true";
    lastMaintenanceCheck = Date.now();

    return data;
  } catch (error) {
    console.error("Error getting maintenance data:", error);
    return {
      maintenance_active: "false",
      maintenance_title: "Mohon Maaf",
      maintenance_message: "Dashboard sedang tidak dapat diakses.",
      maintenance_start: "",
      maintenance_end: "",
      maintenance_type: "system",
      maintenance_bg_type: "gradient",
      maintenance_bg_video: "",
      maintenance_logo_url: ""
    };
  }
}
