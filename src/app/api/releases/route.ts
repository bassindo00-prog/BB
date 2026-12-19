import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { resolveMediaUrl } from "@/lib/r2";
import { sendReleaseApprovedEmail, sendReleaseRejectedEmail } from "@/lib/email";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: Request) {
  try {
    const session = await auth();
    const { searchParams } = new URL(req.url);
    const all = searchParams.get("all") === "true";

    // @ts-ignore
    const isAdmin = session?.user?.role === "ADMIN";

    let rawReleases;
    if (all && isAdmin) {
      rawReleases = await prisma.release.findMany({
        include: {
          artist: { include: { user: true } },
          tracks: true,
        },
        orderBy: { createdAt: "desc" },
      });
    } else {
      const userId = session?.user?.id;
      if (!userId) {
        return NextResponse.json({ releases: [] });
      }
      rawReleases = await prisma.release.findMany({
        where: {
          artist: { userId },
        },
        include: {
          artist: { include: { user: true } },
          tracks: true,
        },
        orderBy: { createdAt: "desc" },
      });
    }

    const releases = rawReleases.map((r) => {
      const firstTrack = r.tracks[0];
      const releaseDateStr =
        r.releaseDate instanceof Date && !isNaN(r.releaseDate.getTime())
          ? r.releaseDate.toLocaleDateString("id-ID", {
              day: "numeric",
              month: "short",
              year: "numeric",
            })
          : "-";

      let statusUi = "Pending";
      if (r.status === "APPROVED" || r.status === "RELEASED") statusUi = "Approved";
      else if (r.status === "REJECTED") statusUi = "Rejected";

      return {
        id: r.id,
        title: r.title,
        type: r.type || "SINGLE",
        artist: r.artist?.stageName || r.primaryArtist || "Artist",
        genre: r.genre || "Pop",
        releaseDate: releaseDateStr,
        duration: "3:42",
        streams: "15K",
        streamsNum: 15000,
        platform: "Spotify, Apple Music",
        platforms: "Spotify, Apple Music",
        status: statusUi,
        composer: firstTrack?.composer || "-",
        producer: firstTrack?.producer || "-",
        publisher: r.distributor || "-",
        distributor: r.distributor || "-",
        featuring: firstTrack?.featuredArtist || r.featuredArtist || "Tidak ada (Solo)",
        tiktokClip: firstTrack?.tiktokClipStart || "-",
        coverUrl: resolveMediaUrl(r.coverArtworkUrl) || "/logo.png",
        audioFile: firstTrack ? resolveMediaUrl(firstTrack.audioUrl) : "",
        upc: r.upc || firstTrack?.upc || "899214578101",
        isrc: firstTrack?.isrc || "D-HRM-24-00109",
        tracks: (r.tracks || []).map((t, idx) => ({
          id: t.id,
          trackNumber: idx + 1,
          title: t.title,
          audioUrl: resolveMediaUrl(t.audioUrl),
          audioFile: resolveMediaUrl(t.audioUrl),
          composer: t.composer || "-",
          producer: t.producer || "-",
          featuring: t.featuredArtist || "-",
          tiktokClip: t.tiktokClipStart || "-",
          isrc: t.isrc || "-",
          upc: t.upc || r.upc || "-",
        })),
        userId: r.artist?.userId || r.artistId,
        user: {
          id: r.artist?.userId || r.artistId,
          name: r.artist?.user?.name || r.primaryArtist || "Artist",
          email: r.artist?.user?.email || "",
        },
      };
    });

    return NextResponse.json(
      { releases },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (error) {
    console.error("GET releases error:", error);
    return NextResponse.json(
      { error: "Failed to fetch releases" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json({ ok: false, error: "Unauthorized: Silakan login terlebih dahulu" }, { status: 401 });
    }

    const body = await req.json();
    const {
      title,
      type,
      artist,
      artistId,
      featuring,
      composer,
      producer,
      publisher,
      tiktokClip,
      genre,
      releaseDate,
      upc,
      isrc,
      coverUrl,
      audioFile,
      platforms,
      tracks,
    } = body;

    if (!title || !title.trim()) {
      return NextResponse.json({ ok: false, error: "Judul lagu wajib diisi!" }, { status: 400 });
    }

    // 1. Bersihkan nama artis
    const rawArtistName = typeof artist === "string" ? artist.trim() : "";
    const cleanArtistName = rawArtistName
      ? rawArtistName.split(/\s+feat\.|\s+ft\.|\s+with\s+/i)[0].trim()
      : "";

    // 2. Cari profil artist yang sesuai untuk user ini
    let userArtist: any = null;

    // A. Prioritas 1: Berdasarkan artistId langsung jika dikirim
    if (artistId) {
      const artRows = (await prisma.$queryRawUnsafe(
        `SELECT "id", "userId", "stageName", "genre" FROM "Artist" WHERE "id" = $1 AND "userId" = $2 LIMIT 1`,
        artistId,
        userId
      ).catch(() => [])) as any[];
      if (artRows && artRows[0]) {
        userArtist = artRows[0];
      }
    }

    // B. Prioritas 2: Berdasarkan stageName artis yang cocok (case-insensitive)
    if (!userArtist && cleanArtistName) {
      const artRows = (await prisma.$queryRawUnsafe(
        `SELECT "id", "userId", "stageName", "genre" FROM "Artist" WHERE "userId" = $1 AND LOWER("stageName") = LOWER($2) LIMIT 1`,
        userId,
        cleanArtistName
      ).catch(() => [])) as any[];
      if (artRows && artRows[0]) {
        userArtist = artRows[0];
      }
    }

    // C. Prioritas 3: Ambil artist profil milik user ini yang terbaru
    if (!userArtist) {
      const artRows = (await prisma.$queryRawUnsafe(
        `SELECT "id", "userId", "stageName", "genre" FROM "Artist" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 1`,
        userId
      ).catch(() => [])) as any[];
      if (artRows && artRows[0]) {
        userArtist = artRows[0];
      }
    }

    // D. Prioritas 4: Jika belum punya profil artis sama sekali, buatkan otomatis
    if (!userArtist) {
      const artName = cleanArtistName || session?.user?.name || "Artist";
      const newId = `art_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        await prisma.$executeRawUnsafe(
          `INSERT INTO "Artist" ("id", "userId", "stageName", "genre", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, NOW(), NOW())`,
          newId,
          userId,
          artName,
          genre || "Pop"
        );
        userArtist = { id: newId, userId, stageName: artName };
      } catch (eRawCreate) {
        console.error("Failed to auto-create artist profile:", eRawCreate);
      }
    }

    if (!userArtist || !userArtist.id) {
      return NextResponse.json(
        { ok: false, error: "Profil artis tidak ditemukan. Silakan pilih atau buat profil artis terlebih dahulu di menu Profil Artis & Creator." },
        { status: 400 }
      );
    }

    let parsedReleaseDate = new Date();
    if (releaseDate && typeof releaseDate === "string") {
      const parts = releaseDate.split("-");
      if (parts.length === 3 && parts[2].length === 4) {
        parsedReleaseDate = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
      } else {
        parsedReleaseDate = new Date(releaseDate);
      }
    }
    if (isNaN(parsedReleaseDate.getTime())) {
      parsedReleaseDate = new Date();
    }

    // Determine release type: SINGLE, ALBUM, or EP
    const isMultiTrack = Array.isArray(tracks) && tracks.length > 1;
    let releaseType: "SINGLE" | "ALBUM" | "EP" = "SINGLE";
    if (type === "ALBUM" || isMultiTrack) {
      releaseType = "ALBUM";
    } else if (type === "EP") {
      releaseType = "EP";
    }

    // Prepare tracks data
    const tracksToCreate = (Array.isArray(tracks) && tracks.length > 0)
      ? tracks.map((t: any, idx: number) => ({
          title: t.title || `${title} - Track ${idx + 1}`,
          audioUrl: t.audioUrl || t.audioFile || audioFile || "",
          featuredArtist: t.featuring || t.featuredArtist || null,
          composer: t.composer || composer || null,
          producer: t.producer || producer || null,
          isrc: t.isrc || isrc || null,
          upc: t.upc || upc || null,
          tiktokClipStart: t.tiktokClip || t.tiktokClipStart || tiktokClip || null,
        }))
      : [
          {
            title: title,
            audioUrl: audioFile || "",
            featuredArtist: featuring || null,
            composer: composer || null,
            producer: producer || null,
            isrc: isrc || null,
            upc: upc || null,
            tiktokClipStart: tiktokClip || null,
          },
        ];

    const newRelease = await prisma.release.create({
      data: {
        artistId: userArtist.id,
        title: title.trim(),
        type: releaseType,
        primaryArtist: rawArtistName || userArtist.stageName || "Artist",
        featuredArtist: featuring || null,
        genre: genre || "Pop",
        language: "Indonesian",
        distributor: publisher || null,
        coverArtworkUrl: coverUrl || "/logo.png",
        releaseDate: parsedReleaseDate,
        status: "PENDING",
        upc: upc || null,
        tracks: {
          create: tracksToCreate,
        },
      },
      include: { tracks: true, artist: true },
    });

    // Notify Telegram if configured
    try {
      const { sendTelegramReleaseNotification } = await import("@/lib/telegramBot");
      await sendTelegramReleaseNotification({
        title: title.trim(),
        artist: rawArtistName || userArtist.stageName,
        genre: genre || "Pop",
        audioUrl: audioFile,
        releaseDate: parsedReleaseDate.toISOString(),
        userName: session.user.name || session.user.email,
        platforms: platforms || "All DSP Platforms",
      });
    } catch (teleErr) {
      console.warn("Telegram notification warning:", teleErr);
    }

    // Revalidate paths for admin and dashboard
    try {
      revalidatePath("/admin");
      revalidatePath("/admin/releases");
      revalidatePath("/admin/my-releases");
      revalidatePath("/dashboard");
      revalidatePath("/dashboard/releases");
    } catch (revErr) {
      console.warn("Revalidate error:", revErr);
    }

    return NextResponse.json({ ok: true, success: true, release: newRelease });
  } catch (error: any) {
    console.error("POST release error:", error);
    return NextResponse.json(
      { ok: false, error: error.message || "Gagal membuat rilisan musik" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await req.json();
    const { id, status, reason = "Belum memenuhi standar distribusi DSP / metadata perlu diperbaiki." } = body;

    if (!id) {
      return NextResponse.json({ error: "Missing release ID" }, { status: 400 });
    }

    // Jika hanya update streams
    if (status === undefined) {
      return NextResponse.json({ ok: true });
    }

    let targetStatus: any = "PENDING";
    if (status === "Approved" || status === "APPROVED") targetStatus = "APPROVED";
    else if (status === "Rejected" || status === "REJECTED") targetStatus = "REJECTED";

    const updated = await prisma.release.update({
      where: { id },
      data: { status: targetStatus },
      include: {
        artist: {
          include: { user: true },
        },
      },
    });

    // Kirim email notifikasi ke pemilik rilis via Resend
    try {
      let userEmail = updated.artist?.user?.email || "";
      let userName = updated.artist?.stageName || updated.artist?.user?.name || updated.primaryArtist || "Musisi";
      let userId = updated.artist?.userId || "";

      if (!userEmail && updated.artistId) {
        const rows = (await prisma.$queryRawUnsafe(
          `SELECT u.id as "userId", u.email, u.name FROM "Artist" a JOIN "User" u ON u.id = a."userId" WHERE a.id = $1 LIMIT 1`,
          updated.artistId
        ).catch(() => [])) as any[];
        if (rows && rows[0]) {
          userEmail = rows[0].email || "";
          userName = rows[0].name || userName;
          userId = rows[0].userId || userId;
        }
      }

      if (userId) {
        await prisma.notification.create({
          data: {
            userId,
            title: `Release ${targetStatus}`,
            message: `Your release "${updated.title}" has been ${targetStatus.toLowerCase()}.`,
          },
        }).catch(() => {});
      }

      if (userEmail) {
        if (targetStatus === "APPROVED") {
          await sendReleaseApprovedEmail(userEmail, userName, updated.title);
        } else if (targetStatus === "REJECTED") {
          await sendReleaseRejectedEmail(userEmail, userName, updated.title, reason);
        }
      }
    } catch (emailErr) {
      console.error("Failed to send release status email:", emailErr);
    }

    return NextResponse.json({ ok: true, release: updated });
  } catch (error) {
    console.error("PATCH release error:", error);
    return NextResponse.json(
      { error: "Failed to update release" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    const idsParam = searchParams.get("ids");

    if (idsParam) {
      const ids = idsParam.split(",").filter(Boolean);
      await prisma.release.deleteMany({
        where: { id: { in: ids } },
      });
      return NextResponse.json({ ok: true });
    }

    if (id) {
      await prisma.release.delete({
        where: { id },
      });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Missing ID" }, { status: 400 });
  } catch (error) {
    console.error("DELETE release error:", error);
    return NextResponse.json(
      { error: "Failed to delete release" },
      { status: 500 }
    );
  }
}

