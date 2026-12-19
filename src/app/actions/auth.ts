"use server";

import { signIn } from "@/auth";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { AuthError } from "next-auth";
import { sendOtpEmail, sendContractToAdminEmail, sendPasswordResetOtpEmail } from "@/lib/email";

import { uploadFileToAPI } from "@/lib/r2-helpers";

export async function loginAction(formData: FormData) {
  const email = (formData.get("email") as string)?.trim().toLowerCase();
  const password = formData.get("password") as string;

  if (!email || !password) {
    return { error: "Silakan masukkan email dan password Anda." };
  }

  try {
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true, password: true, role: true, status: true, rejectionReason: true },
    });

    if (!existingUser || !existingUser.password) {
      return { error: "Email atau password salah." };
    }

    const isCorrectPassword = await bcrypt.compare(password, existingUser.password);
    if (!isCorrectPassword) {
      return { error: "Email atau password salah." };
    }

    if (existingUser.status === "SUSPENDED") {
      return {
        error: "Maaf, akun Anda sedang di-suspend sementara oleh Admin BREAKOUT Music Record.",
      };
    }

    if (existingUser.status === "PENDING") {
      return {
        error: "Akun Anda masih menunggu proses verifikasi Admin.",
      };
    }

    if (existingUser.status === "REJECTED") {
      return {
        error: "Pendaftaran ditolak: " + (existingUser.rejectionReason || "Silakan hubungi Admin."),
      };
    }

    await signIn("credentials", {
      email,
      password,
      redirect: false,
    });

    return { success: true, role: existingUser.role || "USER" };
  } catch (error: any) {
    if (error instanceof Error && error.message.includes("NEXT_REDIRECT")) {
      throw error;
    }
    const causeMsg = error?.cause?.err?.message || error?.message || "";
    if (causeMsg.toLowerCase().includes("suspend") || causeMsg.toLowerCase().includes("dinonaktifkan")) {
      return {
        error: "Maaf, akun Anda sedang di-suspend sementara oleh Admin BREAKOUT Music Record.",
      };
    }
    if (causeMsg.includes("Akun Anda masih menunggu") || causeMsg.includes("Pendaftaran ditolak")) {
      return { error: causeMsg };
    }
    console.error("Login error:", error);
    return { error: "Email atau password salah." };
  }
}

export async function sendOtpAction(email: string) {
  if (!email) return { error: "Email is required" };

  try {
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) return { error: "Email already in use" };

    const otp = Math.floor(100000 + Math.random() * 900000).toString(); // 6 digits
    const hashedOtp = await bcrypt.hash(otp, 10);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // Check rate limit (resendCount) within last 30 minutes
    const recentToken = await prisma.verificationToken.findFirst({
      where: { 
        email, 
        createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } 
      },
      orderBy: { createdAt: 'desc' }
    });

    if (recentToken && recentToken.resendCount >= 3) {
      return { error: "Terlalu banyak permintaan. Silakan coba lagi setelah 30 menit." };
    }

    const resendCount = recentToken ? recentToken.resendCount + 1 : 0;

    await prisma.verificationToken.create({
      data: {
        email,
        otp: hashedOtp,
        expiresAt,
        resendCount
      }
    });

    const emailRes = await sendOtpEmail(email, otp);
    if (!emailRes.success) {
      return { error: "Gagal mengirim email OTP" };
    }

    return { success: true };
  } catch (error) {
    console.error("sendOtpAction error:", error);
    return { error: "Gagal mengirim OTP" };
  }
}

export async function registerAction(formData: FormData) {
  const name = formData.get("name") as string;
  const email = formData.get("email") as string;
  const password = formData.get("password") as string;
  const whatsapp = formData.get("whatsapp") as string;
  const youtubeUrl = formData.get("youtubeUrl") as string;
  const stageName = name; // Use Full Name as default Stage Name

  if (!name || !email || !password || !whatsapp || !youtubeUrl) {
    return { error: "Semua field wajib diisi" };
  }

  try {
    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      return { error: "Email already in use" };
    }

    // Lower cost factor (8 instead of 10) for faster hashing on serverless
    const hashedPassword = await bcrypt.hash(password, 8);

    const user = await prisma.user.create({
      data: {
        name,
        email,
        password: hashedPassword,
        whatsapp,
        youtubeUrl,
        role: "USER",
        status: "PENDING",
      },
    });

    // Fire admin notifications in background - don't await (non-blocking)
    prisma.user.findMany({ where: { role: "ADMIN" } }).then(admins => {
      if (admins.length > 0) {
        prisma.notification.createMany({
          data: admins.map(admin => ({
            userId: admin.id,
            title: "New Artist Registration",
            message: `Artist ${stageName} (${name}) has registered and is pending approval.`,
          }))
        }).catch(console.error);
      }
    }).catch(console.error);

    return { success: true, userId: user.id };
  } catch (error) {
    console.error(error);
    return { error: "Failed to register user. Please try again." };
  }
}

export async function getContractUploadUrlsAction(userId: string) {
  try {
    // Return a flag indicating the frontend should use uploadFileToAPI directly
    // or return dummy URLs to maintain API compatibility while client handles upload
    return { 
      success: true,
      useDirectUpload: true, // Signal frontend to use uploadFileToAPI
      userId 
    };
  } catch (error) {
    console.error("getUploadUrls error:", error);
    return { error: "Gagal menyiapkan penyimpanan. Silakan coba lagi." };
  }
}

export async function finalizeContractAction(userId: string, signaturePath: string, pdfPath: string) {
  try {
    // When contract files come via API route, the paths are actually URLs
    // from uploadFileToAPI, so we store them directly
    await prisma.contract.create({
      data: {
        userId,
        version: "1.0",
        pdfUrl: pdfPath,
        signatureUrl: signaturePath
      }
    });
    return { success: true };
  } catch (error) {
    console.error("finalizeContractAction error:", error);
    return { error: "Gagal menyimpan kontrak ke database." };
  }
}

export async function processContractByEmailAction(data: {userId: string; name: string; nik: string; address: string; email: string; whatsapp: string;}) {
  try {
    const emailRes = await sendContractToAdminEmail(data);
    if (emailRes.error) {
      return { error: "Gagal mengirim kontrak ke admin." };
    }
    
    // Save to DB to maintain flow
    await finalizeContractAction(data.userId, "agreed-digitally", "sent-via-email");
    return { success: true };
  } catch (error) {
    console.error("processContractByEmailAction error:", error);
    return { error: "Gagal memproses kontrak." };
  }
}


export async function requestPasswordResetAction(emailRaw: string) {
  const email = emailRaw?.trim().toLowerCase();
  if (!email) {
    return { error: "Silakan masukkan alamat email akun Anda." };
  }

  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, status: true },
    });

    if (!user) {
      return { error: "Email ini tidak terdaftar di sistem BREAKOUT." };
    }

    if (user.status === "SUSPENDED") {
      return { error: "Akun ini sedang di-suspend oleh Admin. Silakan hubungi manajemen." };
    }

    const recentTokens = await prisma.verificationToken.findFirst({
      where: {
        email,
        createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) },
      },
      orderBy: { createdAt: "desc" },
    });

    if (recentTokens && recentTokens.resendCount >= 5) {
      return { error: "Terlalu banyak permintaan reset. Silakan coba lagi setelah 15 menit." };
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const hashedOtp = await bcrypt.hash(otp, 8);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    const resendCount = recentTokens ? recentTokens.resendCount + 1 : 1;

    await prisma.verificationToken.deleteMany({
      where: { email },
    }).catch(() => {});

    await prisma.verificationToken.create({
      data: {
        email,
        otp: hashedOtp,
        expiresAt,
        resendCount,
      },
    });

    const emailRes = await sendPasswordResetOtpEmail(email, otp);
    if (emailRes && (emailRes as any).error) {
      return { error: "Gagal mengirim email verifikasi OTP. Pastikan email Anda aktif." };
    }

    return { success: true, email };
  } catch (error: any) {
    console.error("requestPasswordResetAction error:", error);
    return { error: "Terjadi kesalahan saat memproses permintaan reset password." };
  }
}

export async function resetPasswordWithOtpAction(params: {
  email: string;
  otp: string;
  newPassword: string;
}) {
  const email = params.email?.trim().toLowerCase();
  const otp = params.otp?.trim();
  const newPassword = params.newPassword?.trim();

  if (!email || !otp || !newPassword) {
    return { error: "Email, kode OTP, dan password baru wajib diisi." };
  }

  if (newPassword.length < 6) {
    return { error: "Password baru minimal terdiri dari 6 karakter." };
  }

  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, status: true },
    });

    if (!user) {
      return { error: "Akun tidak ditemukan." };
    }

    const tokenRecord = await prisma.verificationToken.findFirst({
      where: {
        email,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });

    if (!tokenRecord) {
      return { error: "Kode OTP salah atau sudah kedaluwarsa. Silakan minta kode baru." };
    }

    if (tokenRecord.attempts >= 5) {
      return { error: "Terlalu banyak percobaan salah. Silakan minta kode OTP baru." };
    }

    const isMatch = await bcrypt.compare(otp, tokenRecord.otp);
    if (!isMatch) {
      await prisma.verificationToken.update({
        where: { id: tokenRecord.id },
        data: { attempts: { increment: 1 } },
      }).catch(() => {});
      return { error: "Kode OTP yang Anda masukkan salah." };
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    await prisma.verificationToken.deleteMany({
      where: { email },
    }).catch(() => {});

    return { success: true };
  } catch (error: any) {
    console.error("resetPasswordWithOtpAction error:", error);
    return { error: "Gagal mereset password. Silakan coba kembali." };
  }
}
