import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { resolveMediaUrl } from "@/lib/r2";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await auth();
    const userId = session?.user?.id;

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const artists = (await prisma.$queryRawUnsafe(
      `SELECT "id", "userId", "stageName", "bio", "avatarUrl", "genre", "spotifyId", "appleId", "createdAt", "updatedAt"
       FROM "Artist"
       WHERE "userId" = $1
       ORDER BY "createdAt" DESC`,
      userId
    )) as any[];

    return NextResponse.json({
      ok: true,
      artists: (artists || []).map((a: any) => ({
        id: a.id,
        name: a.stageName || a.name || "",
        stageName: a.stageName || a.name || "",
        genre: a.genre || "Pop",
        spotifyId: a.spotifyId || "",
        appleId: a.appleId || "",
        bio: a.bio || "",
        avatarUrl: resolveMediaUrl(a.avatarUrl || a.photoUrl),
        photoUrl: resolveMediaUrl(a.avatarUrl || a.photoUrl),
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      })),
    });
  } catch (error) {
    console.error("GET artists error:", error);
    return NextResponse.json({ error: "Failed to fetch artists" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id;

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { name, genre, spotifyId, appleId, bio, photoUrl } = body;

    if (!name || !name.trim()) {
      return NextResponse.json({ error: "Nama artis wajib diisi!" }, { status: 400 });
    }

    const trimmedName = name.trim();
    const newId = `art_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const finalGenre = genre ? genre.trim() : "Pop";
    const finalSpotify = spotifyId ? spotifyId.trim() : "";
    const finalApple = appleId ? appleId.trim() : "";
    const finalBio = bio ? bio.trim() : null;
    const finalPhoto = photoUrl ? photoUrl.trim() : null;

    // Insert into Artist table with full data
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Artist" (
         "id", "userId", "stageName", "genre", "spotifyId", "appleId", "bio", "avatarUrl", "createdAt", "updatedAt"
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())`,
      newId,
      userId,
      trimmedName,
      finalGenre,
      finalSpotify,
      finalApple,
      finalBio,
      finalPhoto
    );

    // Singkronkan nama & foto User jika masih default atau kosong
    try {
      const userRec = (await prisma.$queryRawUnsafe(
        `SELECT name, image FROM "User" WHERE id = $1 LIMIT 1`,
        userId
      ).catch(() => [])) as any[];

      const currentName = userRec?.[0]?.name;
      if (!currentName || currentName === "User" || currentName === "Artis" || currentName.trim() === "") {
        await prisma.$executeRawUnsafe(
          `UPDATE "User" SET "name" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
          trimmedName,
          userId
        ).catch(() => {});
      }

      if (finalPhoto) {
        await prisma.$executeRawUnsafe(
          `UPDATE "User" SET "image" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
          finalPhoto,
          userId
        ).catch(() => {});
      }
    } catch (eUser) {
      console.warn("Failed to sync user on create artist:", eUser);
    }

    return NextResponse.json({
      ok: true,
      artist: {
        id: newId,
        name: trimmedName,
        stageName: trimmedName,
        genre: finalGenre,
        spotifyId: finalSpotify,
        appleId: finalApple,
        bio: finalBio,
        avatarUrl: resolveMediaUrl(finalPhoto),
        photoUrl: resolveMediaUrl(finalPhoto),
      },
    });
  } catch (error: any) {
    console.error("POST artist error:", error);
    return NextResponse.json({ error: error?.message || "Gagal membuat profil artis" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id;

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { id, name, genre, spotifyId, appleId, bio, photoUrl } = body;

    if (!id) {
      return NextResponse.json({ error: "ID profil artis wajib disertakan!" }, { status: 400 });
    }

    if (!name || !name.trim()) {
      return NextResponse.json({ error: "Nama artis wajib diisi!" }, { status: 400 });
    }

    const trimmedName = name.trim();
    const finalGenre = genre ? genre.trim() : "Pop";
    const finalSpotify = spotifyId ? spotifyId.trim() : "";
    const finalApple = appleId ? appleId.trim() : "";
    const finalBio = bio ? bio.trim() : null;
    const finalPhoto = photoUrl !== undefined ? (photoUrl ? photoUrl.trim() : null) : undefined;

    // 1. Update Artist record
    if (finalPhoto !== undefined) {
      await prisma.$executeRawUnsafe(
        `UPDATE "Artist" SET
           "stageName" = $1,
           "genre" = $2,
           "spotifyId" = $3,
           "appleId" = $4,
           "bio" = $5,
           "avatarUrl" = $6,
           "updatedAt" = NOW()
         WHERE "id" = $7 AND "userId" = $8`,
        trimmedName,
        finalGenre,
        finalSpotify,
        finalApple,
        finalBio,
        finalPhoto,
        id,
        userId
      );
    } else {
      await prisma.$executeRawUnsafe(
        `UPDATE "Artist" SET
           "stageName" = $1,
           "genre" = $2,
           "spotifyId" = $3,
           "appleId" = $4,
           "bio" = $5,
           "updatedAt" = NOW()
         WHERE "id" = $6 AND "userId" = $7`,
        trimmedName,
        finalGenre,
        finalSpotify,
        finalApple,
        finalBio,
        id,
        userId
      );
    }

    // 2. Singkronkan nama artis di tabel Release yang terkait dengan artistId ini
    await prisma.$executeRawUnsafe(
      `UPDATE "Release" SET "primaryArtist" = $1, "updatedAt" = NOW() WHERE "artistId" = $2`,
      trimmedName,
      id
    ).catch(() => {});

    // 3. Singkronkan User.name dan User.image jika perlu
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "User" SET "name" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
        trimmedName,
        userId
      ).catch(() => {});

      if (finalPhoto) {
        await prisma.$executeRawUnsafe(
          `UPDATE "User" SET "image" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
          finalPhoto,
          userId
        ).catch(() => {});
      }
    } catch (eUser) {
      console.warn("Failed to sync user on artist edit:", eUser);
    }

    // Ambil data terbaru dengan explicit columns
    const updatedRows = (await prisma.$queryRawUnsafe(
      `SELECT "id", "userId", "stageName", "bio", "avatarUrl", "genre", "spotifyId", "appleId", "createdAt", "updatedAt"
       FROM "Artist"
       WHERE "id" = $1
       LIMIT 1`,
      id
    ).catch(() => [])) as any[];
    const updated = updatedRows?.[0];

    return NextResponse.json({
      ok: true,
      artist: {
        id,
        name: trimmedName,
        stageName: trimmedName,
        genre: updated?.genre || finalGenre,
        spotifyId: updated?.spotifyId || finalSpotify,
        appleId: updated?.appleId || finalApple,
        bio: updated?.bio || finalBio,
        avatarUrl: resolveMediaUrl(updated?.avatarUrl || finalPhoto),
        photoUrl: resolveMediaUrl(updated?.avatarUrl || finalPhoto),
      },
    });
  } catch (error: any) {
    console.error("PATCH artist error:", error);
    return NextResponse.json({ error: error?.message || "Gagal memperbarui profil artis" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id;

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "ID profil artis wajib disertakan!" }, { status: 400 });
    }

    await prisma.$executeRawUnsafe(
      `DELETE FROM "Artist" WHERE "id" = $1 AND "userId" = $2`,
      id,
      userId
    );

    return NextResponse.json({ ok: true });
  } catch (error: any) {
    console.error("DELETE artist error:", error);
    return NextResponse.json({ error: error?.message || "Gagal menghapus profil artis" }, { status: 500 });
  }
}
