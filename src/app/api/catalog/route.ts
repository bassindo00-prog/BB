import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

async function withDbRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  throw lastErr;
}

// GET all catalog items with optional search & publisher filter
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const q = searchParams.get("q")?.toLowerCase() || searchParams.get("search")?.toLowerCase();
    const publisher = searchParams.get("publisher");
    const limitParam = searchParams.get("limit");
    const pageParam = searchParams.get("page");

    let whereClause: any = {};
    const conditions: any[] = [];

    if (q) {
      conditions.push(
        { songId: { contains: q, mode: "insensitive" } },
        { title: { contains: q, mode: "insensitive" } },
        { artist: { contains: q, mode: "insensitive" } },
        { publisher: { contains: q, mode: "insensitive" } },
        { status: { contains: q, mode: "insensitive" } }
      );
      whereClause.OR = conditions;
    }

    if (publisher && publisher !== "ALL" && publisher !== "all" && publisher !== "Semua Publisher") {
      whereClause.publisher = { contains: publisher, mode: "insensitive" };
    }

    const limit = limitParam ? Math.min(parseInt(limitParam), 3000) : 1000;
    const page = pageParam ? Math.max(parseInt(pageParam), 1) : 1;
    const skip = (page - 1) * limit;

    const shouldFetchPublishers =
      !publisher || publisher === "ALL" || publisher === "all" || searchParams.get("withPublishers") === "true";

    const [items, total, publishersRaw] = await withDbRetry(() =>
      Promise.all([
        prisma.catalog.findMany({
          where: whereClause,
          orderBy: [
            { youtubeLink: { sort: "desc", nulls: "last" } },
            { updatedAt: "desc" },
            { createdAt: "desc" },
          ],
          take: limit,
          skip: skip,
        }),
        prisma.catalog.count({ where: whereClause }),
        shouldFetchPublishers
          ? (prisma.$queryRawUnsafe(`
              SELECT "publisher", count(*)::int as count 
              FROM "Catalog" 
              WHERE "publisher" IS NOT NULL AND "publisher" != ''
              GROUP BY "publisher" 
              ORDER BY count DESC;
            `) as Promise<Array<{ publisher: string; count: number }>>)
          : Promise.resolve([]),
      ])
    );

    return NextResponse.json({
      success: true,
      items,
      catalogs: items,
      total,
      publishers: (publishersRaw || []).map((p) => ({
        publisher: p.publisher,
        name: p.publisher,
        count: Number(p.count) || 0,
      })),
      page,
      limit,
    });
  } catch (error: any) {
    console.error("GET /api/catalog error:", error);
    return NextResponse.json(
      { success: false, items: [], catalogs: [], publishers: [], error: error.message },
      { status: 500 }
    );
  }
}

// POST new catalog item or bulk upload
export async function POST(req: Request) {
  try {
    const body = await req.json();

    if (Array.isArray(body.items) && body.items.length > 0) {
      let createdCount = 0;
      for (const item of body.items) {
        if (!item.songId || !item.title) continue;
        await withDbRetry(() =>
          prisma.catalog.upsert({
            where: { songId: String(item.songId).trim() },
            update: {
              title: String(item.title).trim(),
              artist: String(item.artist || "BREAKOUT Artist").trim(),
              publisher: String(item.publisher || "BREAKOUT Publishing").trim(),
              status: String(item.status || "Aktif").trim(),
              youtubeLink: item.youtubeLink || item.youtubeUrl || null,
              driveLink: item.driveLink || item.driveUrl || null,
            },
            create: {
              songId: String(item.songId).trim(),
              title: String(item.title).trim(),
              artist: String(item.artist || "BREAKOUT Artist").trim(),
              publisher: String(item.publisher || "BREAKOUT Publishing").trim(),
              status: String(item.status || "Aktif").trim(),
              youtubeLink: item.youtubeLink || item.youtubeUrl || null,
              driveLink: item.driveLink || item.driveUrl || null,
            },
          })
        );
        createdCount++;
      }
      return NextResponse.json({ ok: true, success: true, count: createdCount });
    }

    const { songId, title, artist, publisher, status, youtubeLink, youtubeUrl, driveLink, driveUrl } = body;

    if (!songId || !title) {
      return NextResponse.json({ error: "Song ID dan Judul Lagu wajib diisi" }, { status: 400 });
    }

    const catalog = await withDbRetry(() =>
      prisma.catalog.upsert({
        where: { songId: String(songId).trim() },
        update: {
          title: String(title).trim(),
          artist: String(artist || "BREAKOUT Artist").trim(),
          publisher: String(publisher || "BREAKOUT Publishing").trim(),
          status: String(status || "Aktif").trim(),
          youtubeLink: youtubeLink || youtubeUrl || null,
          driveLink: driveLink || driveUrl || null,
        },
        create: {
          songId: String(songId).trim(),
          title: String(title).trim(),
          artist: String(artist || "BREAKOUT Artist").trim(),
          publisher: String(publisher || "BREAKOUT Publishing").trim(),
          status: String(status || "Aktif").trim(),
          youtubeLink: youtubeLink || youtubeUrl || null,
          driveLink: driveLink || driveUrl || null,
        },
      })
    );

    return NextResponse.json({ ok: true, success: true, catalog });
  } catch (error: any) {
    console.error("POST /api/catalog error:", error);
    return NextResponse.json({ error: error.message || "Failed to save catalog" }, { status: 500 });
  }
}

// PATCH update catalog item
export async function PATCH(req: Request) {
  try {
    const body = await req.json();
    const { id, songId, title, artist, publisher, status, youtubeLink, youtubeUrl, driveLink, driveUrl } = body;

    if (!id) {
      return NextResponse.json({ error: "Missing ID" }, { status: 400 });
    }

    const updated = await withDbRetry(() =>
      prisma.catalog.update({
        where: { id },
        data: {
          songId: songId ? String(songId).trim() : undefined,
          title: title ? String(title).trim() : undefined,
          artist: artist ? String(artist).trim() : undefined,
          publisher: publisher ? String(publisher).trim() : undefined,
          status: status ? String(status).trim() : undefined,
          youtubeLink: (youtubeLink || youtubeUrl) !== undefined ? (youtubeLink || youtubeUrl) : undefined,
          driveLink: (driveLink || driveUrl) !== undefined ? (driveLink || driveUrl) : undefined,
        },
      })
    );

    try {
      if (updated.title) {
        await prisma.catalogSong.updateMany({
          where: { title: { equals: updated.title, mode: "insensitive" } },
          data: {
            artist: updated.artist,
            publisher: updated.publisher,
            driveLink: updated.driveLink || undefined,
            isActive: updated.status === "Aktif",
          },
        });
      }
    } catch (eSync) {
      console.warn("Sync to CatalogSong skipped:", eSync);
    }

    return NextResponse.json({ ok: true, success: true, catalog: updated });
  } catch (error: any) {
    console.error("PATCH /api/catalog error:", error);
    return NextResponse.json({ error: error.message || "Failed to update catalog" }, { status: 500 });
  }
}

// DELETE catalog item or bulk delete or whole publisher catalog
export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const idParam = searchParams.get("id");
    const publisherParam = searchParams.get("publisher");
    const idsParam = searchParams.get("ids");
    const clearAll = searchParams.get("clearAll");

    let body: any = null;
    try {
      body = await req.json();
    } catch (_) {}

    if (clearAll === "true") {
      await withDbRetry(() => prisma.catalog.deleteMany({}));
      return NextResponse.json({ ok: true, success: true, message: "Semua katalog berhasil dihapus" });
    }

    const targetPublisher = publisherParam || body?.publisher;
    const targetIds =
      body?.ids || (idsParam ? idsParam.split(",").map((s: string) => s.trim()).filter(Boolean) : null);
    const targetId = idParam || body?.id;

    if (targetPublisher && targetPublisher !== "ALL" && targetPublisher !== "Semua Publisher") {
      const deletedCatalog = await withDbRetry(() =>
        prisma.catalog.deleteMany({
          where: { publisher: { equals: targetPublisher, mode: "insensitive" } },
        })
      );

      let deletedPublisherSongCount = 0;
      try {
        const deletedPub = await prisma.publisherCatalogSong.deleteMany({
          where: { publisher: { equals: targetPublisher, mode: "insensitive" } },
        });
        deletedPublisherSongCount = deletedPub.count;
      } catch (errSync) {
        console.warn("Gagal hapus sync di PublisherCatalogSong:", errSync);
      }

      return NextResponse.json({
        ok: true,
        success: true,
        count: deletedCatalog.count,
        deletedCatalogCount: deletedCatalog.count,
        deletedPublisherSongCount,
        message: `Berhasil menghapus seluruh katalog dari publisher ${targetPublisher} (${deletedCatalog.count} lagu)`,
      });
    }

    if (Array.isArray(targetIds) && targetIds.length > 0) {
      const deletedBulk = await withDbRetry(() =>
        prisma.catalog.deleteMany({
          where: { id: { in: targetIds } },
        })
      );

      return NextResponse.json({
        ok: true,
        success: true,
        count: deletedBulk.count,
        message: `Berhasil menghapus ${deletedBulk.count} lagu secara massal`,
      });
    }

    if (targetId) {
      await withDbRetry(() => prisma.catalog.delete({ where: { id: targetId } }));
      return NextResponse.json({ ok: true, success: true });
    }

    return NextResponse.json(
      { error: "Parameter ID, IDs, atau Publisher wajib disertakan untuk menghapus" },
      { status: 400 }
    );
  } catch (error: any) {
    console.error("DELETE /api/catalog error:", error);
    return NextResponse.json({ error: error.message || "Failed to delete catalog" }, { status: 500 });
  }
}
