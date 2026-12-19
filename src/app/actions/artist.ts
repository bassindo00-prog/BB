"use server";

import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { isMaintenanceActive } from "@/lib/maintenance";

export async function createArtistAction(stageName: string, userId: string) {
  try {
    const session = await auth();

    if (!session?.user?.id || session.user.id !== userId) {
      return { error: "Unauthorized" };
    }

    const active = await isMaintenanceActive();
    if (active && session?.user?.role !== "ADMIN") {
      return { error: "Sistem sedang dalam pemeliharaan (Maintenance Mode)." };
    }

    if (!stageName || stageName.trim() === "") {
      return { error: "Nama artis wajib diisi!" };
    }

    const trimmed = stageName.trim();
    const newId = `art_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    await prisma.$executeRawUnsafe(
      `INSERT INTO "Artist" ("id", "userId", "stageName", "genre", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, 'Pop', NOW(), NOW())`,
      newId,
      session.user.id,
      trimmed
    );

    const artist = {
      id: newId,
      userId: session.user.id,
      stageName: trimmed,
      name: trimmed,
    };

    return { success: true, artist };
  } catch (error: any) {
    console.error("Error creating artist:", error);
    return { error: error?.message || "Failed to create artist" };
  }
}
