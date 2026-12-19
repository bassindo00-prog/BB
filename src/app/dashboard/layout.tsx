export const dynamic = "force-dynamic";
export const revalidate = 0;

import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { isMaintenanceActive } from "@/lib/maintenance";
import { MaintenancePoller } from "@/components/MaintenancePoller";
import { ShieldAlert } from "lucide-react";
import { SignOutButton } from "@/components/SignOutButton";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();

  if (!session?.user) {
    redirect("/login");
  }

  // @ts-ignore
  if (session.user.role === "ADMIN") {
    redirect("/admin");
  }

  // @ts-ignore
  if (session.user.status === "SUSPENDED") {
    return (
      <div className="min-h-screen bg-[#1b1226] text-white flex flex-col items-center justify-center p-6">
        <div className="p-8 sm:p-10 rounded-3xl max-w-md w-full text-center border border-red-500/30 bg-white/5 backdrop-blur-md shadow-2xl space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-red-600/20 text-red-400 mx-auto flex items-center justify-center border border-red-500/40 shadow-lg">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-bold text-red-400">Maaf, Akun Anda Di-Suspend Sementara</h1>
          <p className="text-white/80 text-xs sm:text-sm leading-relaxed">
            Akun musisi Anda sedang dinonaktifkan sementara (di-suspend) oleh Admin BREAKOUT Music Record. Seluruh akses dashboard dibekukan sementara.
          </p>
          <p className="text-[11px] text-white/50">
            Silakan hubungi pihak Admin / Manajemen BREAKOUT Music Record untuk informasi lebih lanjut.
          </p>
          <div className="pt-4 border-t border-white/10 flex justify-center">
            <SignOutButton />
          </div>
        </div>
      </div>
    );
  }

  // Check Maintenance Mode
  const active = await isMaintenanceActive();
  if (active) {
    redirect("/maintenance");
  }

  return (
    <div className="min-h-screen w-full overflow-x-hidden theme-bg-purple text-white">
      <MaintenancePoller />
      {children}
    </div>
  );
}
