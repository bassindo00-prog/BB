export const dynamic = "force-dynamic";
import { prisma } from "@/lib/prisma";
import LoginClient from "./LoginClient";

let cachedBgUrl = "/auth-bg.jpg";
let lastBgFetch = 0;

export default async function LoginPage() {
  const now = Date.now();
  if (now - lastBgFetch > 60000) {
    try {
      const bgPromise = prisma.settings.findUnique({
        where: { key: "auth_bg_image" },
        select: { value: true },
      });
      const timeoutPromise = new Promise<{ value: string | null } | null>((resolve) =>
        setTimeout(() => resolve(null), 1500)
      );
      const bgSetting = await Promise.race([bgPromise, timeoutPromise]);
      if (bgSetting?.value) {
        cachedBgUrl = bgSetting.value;
      }
      lastBgFetch = now;
    } catch (_) {
      // Fallback silently if DB is busy or pool is full
    }
  }

  return <LoginClient bgUrl={cachedBgUrl} />;
}
