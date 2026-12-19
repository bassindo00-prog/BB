"use client";

import { useState } from "react";
import { loginAction, requestPasswordResetAction, resetPasswordWithOtpAction } from "@/app/actions/auth";
import Link from "next/link";
import { Loader2, Mail, KeyRound, Lock, ArrowLeft, CheckCircle2 } from "lucide-react";

export default function LoginClient({ bgUrl }: { bgUrl: string }) {
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Mode: "LOGIN" | "FORGOT_REQUEST" | "FORGOT_VERIFY" | "RESET_SUCCESS"
  const [mode, setMode] = useState<"LOGIN" | "FORGOT_REQUEST" | "FORGOT_VERIFY" | "RESET_SUCCESS">("LOGIN");
  const [resetEmail, setResetEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  // Handler Login Biasa
  async function handleLoginSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const formData = new FormData(e.currentTarget);
      const res = await loginAction(formData);
      if (res?.error) {
        setError(res.error);
        setLoading(false);
      } else {
        const targetUrl = res?.role === "ADMIN" ? "/admin" : "/dashboard";
        window.location.href = targetUrl;
      }
    } catch (err: any) {
      setError(err?.message || "Terjadi kesalahan saat masuk. Silakan coba lagi.");
      setLoading(false);
    }
  }

  // Handler Minta OTP Reset Password
  async function handleRequestOtp(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setLoading(true);

    try {
      const res = await requestPasswordResetAction(resetEmail);
      if (res?.error) {
        setError(res.error);
        setLoading(false);
      } else {
        setSuccessMsg(`Kode verifikasi OTP telah dikirim ke email: ${resetEmail}. Silakan periksa Kotak Masuk / Spam.`);
        setMode("FORGOT_VERIFY");
        setLoading(false);
      }
    } catch (err: any) {
      setError(err?.message || "Gagal mengirim kode reset password.");
      setLoading(false);
    }
  }

  // Handler Verifikasi OTP & Simpan Password Baru
  async function handleResetPasswordSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (newPassword.length < 6) {
      setError("Password baru minimal terdiri dari 6 karakter.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("Password baru dan konfirmasi password tidak cocok.");
      return;
    }

    setLoading(true);
    try {
      const res = await resetPasswordWithOtpAction({
        email: resetEmail,
        otp: otpCode,
        newPassword,
      });

      if (res?.error) {
        setError(res.error);
        setLoading(false);
      } else {
        setSuccessMsg("Password Anda berhasil diperbarui! Silakan login dengan password baru.");
        setMode("RESET_SUCCESS");
        setLoading(false);
      }
    } catch (err: any) {
      setError(err?.message || "Gagal memperbarui password.");
      setLoading(false);
    }
  }

  return (
    <main className="relative min-h-[100dvh] w-full flex items-center justify-center p-4 overflow-hidden">
      <div
        className="fixed inset-0 -z-20"
        style={{
          backgroundImage: `url(${bgUrl})`,
          backgroundSize: "cover",
          backgroundPosition: "center",
          backgroundRepeat: "no-repeat",
        }}
      />
      <div className="fixed inset-0 bg-black/40 -z-10" />

      {/* Glass Card */}
      <div
        className="relative z-10 w-full max-w-[390px] sm:max-w-[440px] rounded-[32px] p-7 sm:p-10 flex flex-col my-8"
        style={{
          background: "rgba(255, 255, 255, 0.08)",
          border: "1px solid rgba(255, 255, 255, 0.3)",
          boxShadow: "0 8px 32px rgba(0, 0, 0, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.3)",
        }}
      >
        {/* Header Logo */}
        <div className="flex flex-col items-center mb-6 mt-1 text-center">
          <h1 className="font-extrabold text-white text-2xl sm:text-3xl tracking-widest uppercase drop-shadow-lg">
            BREAKOUT<br />
            <span className="text-white/80 text-base sm:text-xl mt-1 block tracking-[0.3em]">MUSIC RECORD</span>
          </h1>
        </div>

        {/* Notifikasi Pesan Sukses */}
        {successMsg && (
          <div className="mb-4 p-3.5 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-xs font-medium text-center leading-relaxed flex items-center gap-2 justify-center">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Notifikasi Pesan Error */}
        {error && (
          <div className="mb-4 p-3.5 rounded-2xl bg-red-500/20 border border-red-400/40 text-red-100 text-xs font-medium text-center leading-relaxed">
            {error}
          </div>
        )}

        {/* =========================================
            MODE 1: FORM LOGIN NORMAL
        ========================================= */}
        {mode === "LOGIN" && (
          <>
            <form onSubmit={handleLoginSubmit} className="flex flex-col gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-white/90 ml-1">Email address</label>
                <input
                  name="email"
                  type="email"
                  required
                  className="w-full rounded-2xl px-4 py-3.5 text-white text-sm outline-none transition-all"
                  style={{
                    background: "rgba(255,255,255,0.12)",
                    border: "1px solid rgba(255,255,255,0.3)",
                  }}
                  onFocus={(e) => {
                    e.target.style.background = "rgba(255,255,255,0.2)";
                    e.target.style.borderColor = "#C77DFF";
                  }}
                  onBlur={(e) => {
                    e.target.style.background = "rgba(255,255,255,0.12)";
                    e.target.style.borderColor = "rgba(255,255,255,0.3)";
                  }}
                  placeholder="nama@email.com"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-white/90 ml-1">Password</label>
                <input
                  name="password"
                  type="password"
                  required
                  className="w-full rounded-2xl px-4 py-3.5 text-white text-sm outline-none transition-all"
                  style={{
                    background: "rgba(255,255,255,0.12)",
                    border: "1px solid rgba(255,255,255,0.3)",
                  }}
                  onFocus={(e) => {
                    e.target.style.background = "rgba(255,255,255,0.2)";
                    e.target.style.borderColor = "#C77DFF";
                  }}
                  onBlur={(e) => {
                    e.target.style.background = "rgba(255,255,255,0.12)";
                    e.target.style.borderColor = "rgba(255,255,255,0.3)";
                  }}
                  placeholder="••••••••"
                />
              </div>

              <div className="flex justify-between items-center px-1">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSuccessMsg(null);
                    setMode("FORGOT_REQUEST");
                  }}
                  className="text-xs font-medium text-purple-200 hover:text-white underline underline-offset-4 transition"
                >
                  Lupa Password? / Reset Password
                </button>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="mt-2 w-full bg-gradient-to-b from-[#A370F7] via-[#8B44F7] to-[#7322EA] hover:from-[#B184F9] hover:to-[#7E33ED] text-white font-bold text-base py-3.5 rounded-2xl shadow-[0_10px_30px_rgba(139,68,247,0.5)] border border-white/20 transition-all active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Login"}
              </button>
            </form>

            <div className="mt-8 text-center text-xs text-white/80">
              Belum punya akun musisi?{" "}
              <Link href="/register" className="font-extrabold text-white hover:text-[#C77DFF] transition ml-1 underline">
                Daftar Sekarang
              </Link>
            </div>
          </>
        )}

        {/* =========================================
            MODE 2: LUPA PASSWORD - INPUT EMAIL
        ========================================= */}
        {mode === "FORGOT_REQUEST" && (
          <form onSubmit={handleRequestOtp} className="flex flex-col gap-4">
            <div className="text-center mb-1">
              <div className="w-12 h-12 rounded-2xl bg-purple-500/20 border border-purple-400/40 text-purple-300 mx-auto flex items-center justify-center mb-2">
                <KeyRound className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-white">Reset Password</h2>
              <p className="text-xs text-white/70 mt-1">
                Masukkan email akun Anda. Kami akan mengirimkan kode verifikasi OTP ke Kotak Masuk email Anda.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-white/90 ml-1">Email address</label>
              <div className="relative">
                <input
                  type="email"
                  required
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  className="w-full rounded-2xl px-4 py-3.5 text-white text-sm outline-none transition-all pl-11"
                  style={{
                    background: "rgba(255,255,255,0.12)",
                    border: "1px solid rgba(255,255,255,0.3)",
                  }}
                  placeholder="nama@email.com"
                />
                <Mail className="w-5 h-5 text-white/50 absolute left-3.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || !resetEmail}
              className="mt-2 w-full bg-gradient-to-b from-[#A370F7] via-[#8B44F7] to-[#7322EA] hover:from-[#B184F9] text-white font-bold text-sm py-3.5 rounded-2xl shadow-[0_10px_30px_rgba(139,68,247,0.5)] border border-white/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Kirim Kode OTP ke Email"}
            </button>

            <button
              type="button"
              onClick={() => {
                setError(null);
                setSuccessMsg(null);
                setMode("LOGIN");
              }}
              className="mt-2 text-xs text-white/70 hover:text-white flex items-center justify-center gap-1.5 transition py-2"
            >
              <ArrowLeft className="w-4 h-4" /> Kembali ke Halaman Login
            </button>
          </form>
        )}

        {/* =========================================
            MODE 3: VERIFIKASI OTP & BUAT PASSWORD BARU
        ========================================= */}
        {mode === "FORGOT_VERIFY" && (
          <form onSubmit={handleResetPasswordSubmit} className="flex flex-col gap-3.5">
            <div className="text-center mb-1">
              <div className="w-12 h-12 rounded-2xl bg-purple-500/20 border border-purple-400/40 text-purple-300 mx-auto flex items-center justify-center mb-2">
                <Lock className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-white">Buat Password Baru</h2>
              <p className="text-xs text-white/70 mt-1">
                Cek pesan masuk di email <strong className="text-purple-200">{resetEmail}</strong> lalu masukkan 6 digit kode OTP.
              </p>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-white/90 ml-1">Kode OTP (6 Digit)</label>
              <input
                type="text"
                required
                maxLength={6}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ""))}
                className="w-full rounded-2xl px-4 py-3 text-white text-center font-mono text-xl tracking-[0.4em] outline-none transition-all"
                style={{
                  background: "rgba(255,255,255,0.15)",
                  border: "1px solid rgba(255,255,255,0.4)",
                }}
                placeholder="000000"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-white/90 ml-1">Password Baru</label>
              <input
                type="password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-2xl px-4 py-3 text-white text-sm outline-none transition-all"
                style={{
                  background: "rgba(255,255,255,0.12)",
                  border: "1px solid rgba(255,255,255,0.3)",
                }}
                placeholder="Minimal 6 karakter"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-white/90 ml-1">Konfirmasi Password Baru</label>
              <input
                type="password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-2xl px-4 py-3 text-white text-sm outline-none transition-all"
                style={{
                  background: "rgba(255,255,255,0.12)",
                  border: "1px solid rgba(255,255,255,0.3)",
                }}
                placeholder="Ulangi password baru"
              />
            </div>

            <button
              type="submit"
              disabled={loading || !otpCode || !newPassword}
              className="mt-2 w-full bg-gradient-to-b from-[#A370F7] via-[#8B44F7] to-[#7322EA] hover:from-[#B184F9] text-white font-bold text-sm py-3.5 rounded-2xl shadow-[0_10px_30px_rgba(139,68,247,0.5)] border border-white/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Simpan Password Baru"}
            </button>

            <div className="flex justify-between items-center text-xs text-white/70 pt-1">
              <button
                type="button"
                onClick={handleRequestOtp}
                disabled={loading}
                className="text-purple-200 hover:text-white underline underline-offset-2"
              >
                Kirim Ulang Kode OTP
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setSuccessMsg(null);
                  setMode("LOGIN");
                }}
                className="hover:text-white"
              >
                Batal
              </button>
            </div>
          </form>
        )}

        {/* =========================================
            MODE 4: RESET BERHASIL
        ========================================= */}
        {mode === "RESET_SUCCESS" && (
          <div className="text-center py-4 space-y-4">
            <div className="w-16 h-16 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-400 mx-auto flex items-center justify-center">
              <CheckCircle2 className="w-9 h-9" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">Password Berhasil Diubah!</h2>
              <p className="text-xs text-white/80 mt-1 leading-relaxed">
                Akun Anda telah diperbarui dengan password yang baru. Silakan login kembali ke dashboard Anda.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setSuccessMsg(null);
                setMode("LOGIN");
              }}
              className="w-full bg-gradient-to-b from-[#A370F7] via-[#8B44F7] to-[#7322EA] hover:from-[#B184F9] text-white font-bold text-base py-3.5 rounded-2xl shadow-[0_10px_30px_rgba(139,68,247,0.5)] border border-white/20 transition-all"
            >
              Masuk Sekarang
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
