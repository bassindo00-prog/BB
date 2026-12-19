import fs from "fs";
import path from "path";
import { prisma } from "@/lib/prisma";
import * as XLSX from "xlsx";
import { sendReleaseApprovedEmail, sendReleaseRejectedEmail, sendWithdrawalPaidEmail, sendWithdrawalRejectedEmail } from "@/lib/email";

// Helper log audit
export async function logAdminAction(adminId: string, actionDesc: string) {
  try {
    // Cari user admin yang valid di db
    let validAdminId = adminId;
    const adminUser = await prisma.user.findFirst({
      where: {
        OR: [
          { id: adminId },
          { role: "ADMIN" }
        ]
      },
      select: { id: true }
    });
    if (adminUser) validAdminId = adminUser.id;

    await prisma.activityLog.create({
      data: {
        userId: validAdminId,
        action: `[HERMES-AI] ${actionDesc}`,
      },
    });
  } catch (err) {
    console.warn("Failed to create activity log:", err);
  }
}

// 1. MODUL ARTIST MANAGEMENT
export async function getArtistsSummary(query?: string, status?: string) {
  const where: any = { role: "USER" };
  if (status && status !== "ALL") {
    where.status = status;
  }
  if (query) {
    where.OR = [
      { name: { contains: query, mode: "insensitive" } },
      { email: { contains: query, mode: "insensitive" } },
      { id: { equals: query } },
    ];
  }

  const artists = await prisma.user.findMany({
    where,
    select: {
      id: true,
      name: true,
      email: true,
      status: true,
      createdAt: true,
    },
    take: 50,
    orderBy: { createdAt: "desc" },
  });

  const total = await prisma.user.count({ where: { role: "USER" } });
  const activeCount = await prisma.user.count({ where: { role: "USER", status: "APPROVED" } });
  const suspendedCount = await prisma.user.count({ where: { role: "USER", status: "SUSPENDED" } });
  const pendingCount = await prisma.user.count({ where: { role: "USER", status: "PENDING" } });

  return {
    total,
    activeCount,
    suspendedCount,
    pendingCount,
    returnedCount: artists.length,
    artists: artists.map((a) => ({
      id: a.id,
      name: a.name || "Tanpa Nama",
      email: a.email,
      status: a.status,
      joined: a.createdAt.toISOString().split("T")[0],
    })),
  };
}

export async function toggleArtistStatus(userQueryOrId: string, targetStatus: "APPROVED" | "SUSPENDED", adminId: string) {
  if (!userQueryOrId) {
    throw new Error("ID atau nama musisi wajib disertakan");
  }

  const cleanQuery = String(userQueryOrId).trim();

  // Cari berdasarkan ID langsung, atau nama artis, atau email
  const user = await prisma.user.findFirst({
    where: {
      OR: [
        { id: cleanQuery },
        { email: { equals: cleanQuery, mode: "insensitive" } },
        { name: { contains: cleanQuery, mode: "insensitive" } },
      ],
    },
    select: { id: true, name: true, email: true, status: true, role: true },
  });

  if (!user) {
    throw new Error(`Musisi "${cleanQuery}" tidak ditemukan di database.`);
  }

  if (user.role === "ADMIN") {
    throw new Error("Akun Administrator tidak dapat di-suspend.");
  }

  const prevStatus = user.status;

  await prisma.user.update({
    where: { id: user.id },
    data: { status: targetStatus },
  });

  await prisma.$executeRawUnsafe(
    `UPDATE "users" SET "status" = $1 WHERE "id" = $2`,
    targetStatus,
    user.id
  ).catch(() => {});

  await logAdminAction(adminId, `Ubah status musisi "${user.name || user.email}" (ID: ${user.id}) dari ${prevStatus} menjadi ${targetStatus}`);

  return {
    success: true,
    user: { id: user.id, name: user.name, email: user.email, prevStatus, newStatus: targetStatus },
    message: `Akun musisi "${user.name || user.email}" berhasil diubah menjadi ${targetStatus}.`,
  };
}

// 2. MODUL RELEASE MANAGEMENT
export async function getReleasesSummary(query?: string, status?: string) {
  const where: any = {};
  if (status && status !== "ALL") {
    where.status = status;
  }
  if (query && query.trim()) {
    const cleanQ = query.trim();
    where.OR = [
      { id: cleanQ },
      { title: { contains: cleanQ, mode: "insensitive" } },
      { primaryArtist: { contains: cleanQ, mode: "insensitive" } },
      { featuredArtist: { contains: cleanQ, mode: "insensitive" } },
      {
        artist: {
          OR: [
            { stageName: { contains: cleanQ, mode: "insensitive" } },
            { user: { name: { contains: cleanQ, mode: "insensitive" } } },
            { user: { email: { contains: cleanQ, mode: "insensitive" } } },
          ],
        },
      },
    ];
  }

  const releases = await prisma.release.findMany({
    where,
    include: {
      artist: {
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
        },
      },
      tracks: {
        select: { id: true, title: true, isrc: true, upc: true },
      },
    },
    take: 50,
    orderBy: { createdAt: "desc" },
  });

  const totalPending = await prisma.release.count({ where: { status: "PENDING" } });
  const totalApproved = await prisma.release.count({ where: { status: "APPROVED" } });
  const totalRejected = await prisma.release.count({ where: { status: "REJECTED" } });

  return {
    totalPending,
    totalApproved,
    totalRejected,
    returnedCount: releases.length,
    releases: releases.map((r) => ({
      id: r.id,
      title: r.title,
      artist: r.artist?.stageName || r.primaryArtist || r.artist?.user?.name || "Musisi",
      status: r.status,
      genre: r.genre || "-",
      upc: r.upc || r.tracks?.[0]?.upc || "-",
      isrc: r.tracks?.[0]?.isrc || "-",
      userEmail: r.artist?.user?.email || "-",
      userId: r.artist?.userId || r.artist?.user?.id || "-",
      createdAt: r.createdAt.toISOString().split("T")[0],
    })),
  };
}

export async function updateReleaseReview(releaseQueryOrId: string, action: "APPROVE" | "REJECT", reason?: string, adminId?: string) {
  const clean = String(releaseQueryOrId).trim();

  // Cari release berdasarkan ID, title, atau nama artis
  const release = await prisma.release.findFirst({
    where: {
      OR: [
        { id: clean },
        { title: { contains: clean, mode: "insensitive" } },
        { primaryArtist: { contains: clean, mode: "insensitive" } },
        {
          artist: {
            OR: [
              { stageName: { contains: clean, mode: "insensitive" } },
              { user: { name: { contains: clean, mode: "insensitive" } } },
              { user: { email: { contains: clean, mode: "insensitive" } } },
            ],
          },
        },
      ],
    },
    include: {
      artist: {
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
        },
      },
      tracks: true,
    },
    orderBy: { createdAt: "desc" },
  });

  if (!release) throw new Error(`Rilisan lagu "${clean}" tidak ditemukan di antrean.`);

  const newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";
  const updatedRelease = await prisma.release.update({
    where: { id: release.id },
    data: {
      status: newStatus,
    },
  });

  const artistUser = release.artist?.user;
  const artistUserId = release.artist?.userId || artistUser?.id;
  const artistName = release.artist?.stageName || release.primaryArtist || artistUser?.name || "Musisi";
  const artistEmail = artistUser?.email;

  // Notifikasi in-app
  if (artistUserId) {
    await prisma.notification.create({
      data: {
        userId: artistUserId,
        title: `Release ${newStatus}`,
        message: `Rilisan "${release.title}" telah ${newStatus === "APPROVED" ? "disetujui (Approved)" : "ditolak (Rejected)"}.${reason ? " Alasan: " + reason : ""}`,
      },
    }).catch((err) => console.warn("Failed to create in-app notification:", err));
  }

  // Notifikasi email
  if (artistEmail) {
    if (action === "APPROVE") {
      await sendReleaseApprovedEmail(artistEmail, artistName, release.title).catch((e) => console.warn("Email approve err:", e));
    } else {
      await sendReleaseRejectedEmail(artistEmail, artistName, release.title, reason || "Tidak memenuhi standar audio/metadata").catch((e) => console.warn("Email reject err:", e));
    }
  }

  // Sync Telegram if exists
  if (updatedRelease.telegramMessageId) {
    try {
      const { updateTelegramReleaseMessage } = await import("@/lib/telegramBot");
      await updateTelegramReleaseMessage(updatedRelease.telegramMessageId, newStatus, "Hermes AI").catch(() => {});
    } catch (e) {
      console.warn("Telegram sync err:", e);
    }
  }

  if (adminId) {
    await logAdminAction(adminId, `${action} rilisan lagu "${release.title}" oleh ${artistName} (User: ${artistEmail || "-"})`);
  }

  return {
    success: true,
    releaseId: release.id,
    title: release.title,
    artist: artistName,
    status: newStatus,
    reason: action === "REJECT" ? reason : undefined,
    message: `Rilisan lagu "${release.title}" oleh ${artistName} berhasil diubah statusnya menjadi ${newStatus}.`,
  };
}

// 3. MODUL WITHDRAWAL MANAGEMENT
export async function getWithdrawalsSummary(status?: string) {
  const where: any = {};
  if (status && status !== "ALL") {
    where.status = status;
  }

  const wds = await prisma.withdrawRequest.findMany({
    where,
    select: {
      id: true,
      amount: true,
      bankName: true,
      accountName: true,
      accountNumber: true,
      status: true,
      createdAt: true,
      user: {
        select: { id: true, name: true, email: true },
      },
    },
    take: 50,
    orderBy: { createdAt: "desc" },
  });

  const totalPending = await prisma.withdrawRequest.count({ where: { status: "PENDING" } });
  const pendingAmountAgg = await prisma.withdrawRequest.aggregate({
    where: { status: "PENDING" },
    _sum: { amount: true },
  });

  return {
    totalPending,
    totalPendingAmount: pendingAmountAgg._sum.amount || 0,
    returnedCount: wds.length,
    withdrawals: wds.map((w) => ({
      id: w.id,
      amount: w.amount,
      bank: w.bankName,
      accountHolder: w.accountName,
      accountNumber: w.accountNumber,
      status: w.status,
      userEmail: w.user?.email || "-",
      createdAt: w.createdAt.toISOString().split("T")[0],
    })),
  };
}

export async function processWithdrawalAction(withdrawId: string, action: "APPROVE" | "REJECT", adminId: string) {
  const wr = await prisma.withdrawRequest.findUnique({
    where: { id: withdrawId },
    include: { user: true },
  });

  if (!wr) throw new Error(`Permintaan penarikan ID ${withdrawId} tidak ditemukan`);
  if (wr.status !== "PENDING") throw new Error(`Penarikan ID ${withdrawId} sudah diproses sebelumnya (${wr.status})`);

  const newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";

  await prisma.withdrawRequest.update({
    where: { id: withdrawId },
    data: { status: newStatus },
  });

  if (action === "APPROVE" && wr.userId && wr.amount > 0) {
    await prisma.$executeRawUnsafe(
      `UPDATE "User" SET "royaltyBalance" = GREATEST(0, COALESCE("royaltyBalance", 0) - $1), "updatedAt" = NOW() WHERE "id" = $2`,
      Number(wr.amount),
      wr.userId
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `UPDATE "users" SET "royaltyBalance" = GREATEST(0, COALESCE("royaltyBalance", 0) - $1) WHERE "id" = $2`,
      Number(wr.amount),
      wr.userId
    ).catch(() => {});
  }

  if (wr.user?.email) {
    if (action === "APPROVE") {
      await sendWithdrawalPaidEmail(wr.user.email, wr.user.name || wr.accountName || "Musisi");
    } else {
      await sendWithdrawalRejectedEmail(wr.user.email, wr.user.name || wr.accountName || "Musisi");
    }
  }

  await logAdminAction(adminId, `${action} withdraw Rp ${wr.amount.toLocaleString("id-ID")} untuk ${wr.user?.name || wr.user?.email}`);

  return {
    success: true,
    withdrawId,
    amount: wr.amount,
    user: wr.user?.name || wr.user?.email,
    newStatus,
  };
}

// 4. MODUL ROYALTY & STATISTIK DATABASE
export async function getPlatformOverviewStats() {
  const [totalUsers, activeUsers, totalReleases, approvedReleases, pendingReleases, pendingWds] = await Promise.all([
    prisma.user.count({ where: { role: "USER" } }),
    prisma.user.count({ where: { role: "USER", status: "APPROVED" } }),
    prisma.release.count(),
    prisma.release.count({ where: { status: "APPROVED" } }),
    prisma.release.count({ where: { status: "PENDING" } }),
    prisma.withdrawRequest.count({ where: { status: "PENDING" } }),
  ]);

  const rawBalances = (await prisma.$queryRawUnsafe(`
    SELECT 
      SUM("royaltyBalance") as "totalBalance",
      MAX("royaltyBalance") as "maxBalance",
      COUNT(CASE WHEN "royaltyBalance" > 0 THEN 1 END) as "artistsWithBalance"
    FROM "User"
    WHERE "role" = 'USER'
  `).catch(() => [])) as any[];

  const statBal = rawBalances?.[0] || {};

  return {
    users: { total: totalUsers, active: activeUsers },
    releases: { total: totalReleases, approved: approvedReleases, pending: pendingReleases },
    withdrawals: { pendingCount: pendingWds },
    royalty: {
      totalCirculatingBalance: Number(statBal.totalBalance || 0),
      maxSingleBalance: Number(statBal.maxBalance || 0),
      artistsWithBalanceCount: Number(statBal.artistsWithBalance || 0),
    },
  };
}

export async function findArtistsWithHighBalance(minBalance: number = 1000000) {
  const rows = (await prisma.$queryRawUnsafe(`
    SELECT id, name, email, "royaltyBalance", "totalStreams", "royaltyMonth"
    FROM "User"
    WHERE "role" = 'USER' AND "royaltyBalance" >= $1
    ORDER BY "royaltyBalance" DESC
    LIMIT 25
  `, Number(minBalance)).catch(() => [])) as any[];

  return rows.map((r: any) => ({
    id: r.id,
    name: r.name || "Tanpa Nama",
    email: r.email,
    balance: Number(r.royaltyBalance || 0),
    streams: Number(r.totalStreams || 0),
    month: r.royaltyMonth || "-",
  }));
}


export async function inputArtistRoyalty({
  artistQueryOrId,
  grossAmount,
  cutPercentage = 30,
  month,
  streams,
  mode = "ADD",
  adminId,
}: {
  artistQueryOrId: string;
  grossAmount: number;
  cutPercentage?: number;
  month?: string;
  streams?: number;
  mode?: "ADD" | "SET";
  adminId?: string;
}) {
  if (!artistQueryOrId) {
    throw new Error("Nama musisi, email, atau ID wajib disertakan.");
  }

  const cleanQuery = String(artistQueryOrId).trim();
  const user = await prisma.user.findFirst({
    where: {
      OR: [
        { id: cleanQuery },
        { email: { equals: cleanQuery, mode: "insensitive" } },
        { name: { contains: cleanQuery, mode: "insensitive" } },
      ],
    },
    select: { id: true, name: true, email: true, status: true, role: true },
  });

  if (!user) {
    throw new Error(`Musisi "${cleanQuery}" tidak ditemukan di database.`);
  }

  const gross = Number(grossAmount);
  if (isNaN(gross) || gross <= 0) {
    throw new Error("Nominal royalti kotor (gross) harus berupa angka lebih dari 0.");
  }

  const cutPct = Math.min(100, Math.max(0, Number(cutPercentage ?? 30)));
  const cutAmount = Math.round(gross * (cutPct / 100));
  const netAmount = Math.max(0, gross - cutAmount);

  // Ambil saldo saat ini
  const curBalRows = (await prisma.$queryRawUnsafe(
    `SELECT COALESCE("royaltyBalance", 0) as "currentBalance" FROM "User" WHERE "id"::text = $1 LIMIT 1`,
    user.id
  ).catch(() => [])) as any[];
  const prevBalance = Number(curBalRows?.[0]?.currentBalance || 0);

  const newBalance = mode === "SET" ? netAmount : prevBalance + netAmount;

  const monthNames = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"
  ];
  const curDate = new Date();
  const currentMonthName = month || monthNames[curDate.getMonth()];
  const currentMonthNum = curDate.getMonth() + 1;
  const currentYear = curDate.getFullYear();

  const streamVal = streams !== undefined && streams !== null ? Math.round(Number(streams)) : null;
  const spVal = streamVal !== null ? Math.round(streamVal * 0.70) : 0;
  const apVal = streamVal !== null ? Math.round(streamVal * 0.15) : 0;
  const ytVal = streamVal !== null ? Math.round(streamVal * 0.10) : 0;
  const ttVal = streamVal !== null ? Math.round(streamVal * 0.05) : 0;

  // Update tabel User & users
  if (streamVal !== null) {
    await prisma.$executeRawUnsafe(
      `UPDATE "User" SET 
        "royaltyBalance" = $1,
        "royaltyMonth" = $2,
        "totalStreams" = $3,
        "updatedAt" = NOW()
       WHERE "id"::text = $4`,
      newBalance,
      currentMonthName,
      streamVal,
      user.id
    ).catch(() => {});

    await prisma.$executeRawUnsafe(
      `UPDATE "users" SET 
        "royaltyBalance" = $1,
        "royaltyMonth" = $2,
        "totalStreams" = $3
       WHERE "id"::text = $4`,
      newBalance,
      currentMonthName,
      streamVal,
      user.id
    ).catch(() => {});
  } else {
    await prisma.$executeRawUnsafe(
      `UPDATE "User" SET 
        "royaltyBalance" = $1,
        "royaltyMonth" = $2,
        "updatedAt" = NOW()
       WHERE "id"::text = $3`,
      newBalance,
      currentMonthName,
      user.id
    ).catch(() => {});

    await prisma.$executeRawUnsafe(
      `UPDATE "users" SET 
        "royaltyBalance" = $1,
        "royaltyMonth" = $2
       WHERE "id"::text = $3`,
      newBalance,
      currentMonthName,
      user.id
    ).catch(() => {});
  }

  // Resolusi / pembuatan Artist relation untuk sinkronisasi tabel Royalty
  let artistId: string | null = null;
  const artistRows = (await prisma.$queryRawUnsafe(
    `SELECT id FROM "Artist" WHERE "userId"::text = $1 LIMIT 1`,
    user.id
  ).catch(() => [])) as any[];

  if (artistRows && artistRows.length > 0) {
    artistId = artistRows[0].id;
  } else {
    artistId = `art_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Artist" ("id", "name", "userId", "genre", "createdAt") VALUES ($1, $2, $3, $4, NOW())`,
      artistId,
      user.name || "Musisi",
      user.id,
      "Pop"
    ).catch(() => {});
  }

  let songTitle = "Royalti Distribusi Digital";
  try {
    const relRows = (await prisma.$queryRawUnsafe(
      `SELECT title FROM "Release" WHERE "artistId" = $1 ORDER BY "createdAt" DESC LIMIT 1`,
      artistId
    )) as any[];
    if (relRows && relRows[0]?.title) songTitle = relRows[0].title;
  } catch {}

  const royaltyId = `roy_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const pData = JSON.stringify({
    rawTotalRevenue: gross,
    cutPercentage: cutPct,
    cutAmount,
    netRevenue: netAmount,
    totalStreams: streamVal ?? 0,
    spotify: spVal,
    apple: apVal,
    youtube: ytVal,
    tiktok: ttVal,
    addedAt: new Date().toISOString(),
  });

  await prisma.$executeRawUnsafe(
    `INSERT INTO "Royalty" (
      "id", "artistId", "songName", "month", "year", "totalRevenue",
      "spotifyStreams", "appleMusicStreams", "youtubeStreams", "tiktokStreams",
      "platformData", "createdAt", "updatedAt"
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, NOW(), NOW())`,
    royaltyId,
    artistId,
    songTitle,
    currentMonthNum,
    currentYear,
    newBalance,
    spVal,
    apVal,
    ytVal,
    ttVal,
    pData
  ).catch(() => {});

  // Buat notifikasi in-app
  await prisma.notification.create({
    data: {
      userId: user.id,
      title: "Royalti Baru Masuk",
      message: `Royalti musik Anda sebesar Rp ${netAmount.toLocaleString("id-ID")} (Gross: Rp ${gross.toLocaleString("id-ID")}, Potongan: ${cutPct}%)${streamVal !== null ? `, Streams: ${streamVal.toLocaleString("id-ID")}` : ""} telah berhasil diinput ke saldo Anda. Total saldo sekarang: Rp ${newBalance.toLocaleString("id-ID")}.`,
    },
  }).catch(() => {});

  if (adminId) {
    await logAdminAction(
      adminId,
      `Input royalti musisi "${user.name || user.email}" (Gross: Rp ${gross.toLocaleString("id-ID")}, Potongan: ${cutPct}%, Net: Rp ${netAmount.toLocaleString("id-ID")}, Saldo Baru: Rp ${newBalance.toLocaleString("id-ID")}${streamVal !== null ? `, Streams: ${streamVal}` : ""})`
    );
  }

  return {
    success: true,
    user: { id: user.id, name: user.name, email: user.email },
    grossAmount: gross,
    cutPercentage: cutPct,
    cutAmount,
    netAmount,
    prevBalance,
    newBalance,
    streams: streamVal,
    month: currentMonthName,
    message: `Berhasil menginputkan royalti untuk musisi **${user.name || user.email}**!\n- **Gross (Kotor):** Rp ${gross.toLocaleString("id-ID")}\n- **Potongan (${cutPct}%):** - Rp ${cutAmount.toLocaleString("id-ID")}\n- **Net Masuk (Bersih):** + Rp ${netAmount.toLocaleString("id-ID")}\n- **Saldo Sebelumnya:** Rp ${prevBalance.toLocaleString("id-ID")}\n- **Total Saldo Sekarang:** Rp ${newBalance.toLocaleString("id-ID")}${streamVal !== null ? `\\n- **Total Streaming:** ${streamVal.toLocaleString("id-ID")} streams` : ""}\n- **Periode:** Bulan ${currentMonthName} ${currentYear}`,
  };
}


// Helper serialisasi BigInt
export function serializeBigInt(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === "bigint") return Number(obj);
  if (Array.isArray(obj)) return obj.map(serializeBigInt);
  if (typeof obj === "object") {
    const res: any = {};
    for (const key of Object.keys(obj)) {
      res[key] = serializeBigInt(obj[key]);
    }
    return res;
  }
  return obj;
}

// 5. UNIVERSAL DATABASE QUERY EXPLORER (READ-ONLY)
export async function executeReadOnlyQuery(sqlQuery: string) {
  const cleanSql = sqlQuery.replace(/--.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
  const lower = cleanSql.toLowerCase();

  const forbidden = [
    "insert", "update", "delete", "drop", "alter", "truncate", "create",
    "replace", "grant", "revoke", "lock", "execute", "copy"
  ];

  for (const kw of forbidden) {
    if (new RegExp(`\\b${kw}\\b`, "i").test(lower)) {
      throw new Error(`Operasi modifikasi "${kw.toUpperCase()}" dilarang dalam queryDatabase. Gunakan tools administratif khusus untuk aksi perubahan.`);
    }
  }

  if (!lower.startsWith("select") && !lower.startsWith("with")) {
    throw new Error("Hanya perintah SELECT atau WITH (read-only query) yang diizinkan untuk membaca database.");
  }

  let finalQuery = cleanSql;
  if (!lower.includes("limit")) {
    finalQuery = `${cleanSql} LIMIT 50`;
  }

  const raw = (await prisma.$queryRawUnsafe(finalQuery)) as any[];
  const data = serializeBigInt(raw);

  return {
    success: true,
    query: finalQuery,
    count: Array.isArray(data) ? data.length : 1,
    rows: data,
  };
}

// 6. KATALOG & NOTIFIKASI
export async function searchCatalog(query?: string, publisher?: string) {
  const where: any = {};
  if (publisher) where.publisher = { contains: publisher, mode: "insensitive" };
  if (query && query.trim()) {
    const q = query.trim();
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { artist: { contains: q, mode: "insensitive" } },
      { songId: { contains: q, mode: "insensitive" } },
    ];
  }
  const items = await prisma.catalog.findMany({
    where,
    take: 50,
    orderBy: { id: "desc" },
  });
  return items;
}

export async function sendNotificationToUser(userIdOrQuery: string, title: string, message: string, adminId?: string) {
  const clean = String(userIdOrQuery).trim();
  const user = await prisma.user.findFirst({
    where: {
      OR: [
        { id: clean },
        { email: { equals: clean, mode: "insensitive" } },
        { name: { contains: clean, mode: "insensitive" } },
      ],
    },
    select: { id: true, name: true, email: true },
  });

  if (!user) throw new Error(`Musisi "${clean}" tidak ditemukan.`);

  await prisma.notification.create({
    data: {
      userId: user.id,
      title,
      message,
    },
  });

  if (adminId) {
    await logAdminAction(adminId, `Kirim notifikasi ke "${user.name || user.email}": "${title}"`);
  }

  return {
    success: true,
    user: { id: user.id, name: user.name, email: user.email },
    message: `Notifikasi berhasil dikirimkan ke dashboard musisi ${user.name} (${user.email}).`,
  };
}


// 7. EKSPOR DATA KE FILE EXCEL
export async function exportDatabaseToExcel(reportType: "ROYALTY" | "ARTISTS" | "RELEASES" | "WITHDRAWALS" | "CUSTOM", customSqlQuery?: string) {
  let rows: any[] = [];
  let sheetName = "Laporan";
  let filenamePrefix = "laporan";

  if (reportType === "ARTISTS") {
    rows = (await prisma.$queryRawUnsafe(`
      SELECT 
        u.id as "ID User",
        u.name as "Nama Musisi",
        u.email as "Email",
        u.status as "Status Akun",
        COALESCE(u."royaltyBalance", 0) as "Saldo Royalti (Rp)",
        COALESCE(u."totalStreams", 0) as "Total Streams",
        u."royaltyMonth" as "Bulan Royalti",
        TO_CHAR(u."createdAt", 'YYYY-MM-DD') as "Tanggal Terdaftar"
      FROM "User" u
      WHERE u.role = 'USER'
      ORDER BY u."createdAt" DESC
    `).catch(() => [])) as any[];
    sheetName = "Daftar Musisi";
    filenamePrefix = "laporan_musisi";
  } else if (reportType === "ROYALTY") {
    rows = (await prisma.$queryRawUnsafe(`
      SELECT 
        u.name as "Nama Artis",
        u.email as "Email",
        COALESCE(u."royaltyBalance", 0) as "Saldo Bersih (Rp)",
        ROUND(COALESCE(u."royaltyBalance", 0) / 0.7) as "Estimasi Gross (Rp)",
        ROUND((COALESCE(u."royaltyBalance", 0) / 0.7) * 0.3) as "Potongan Label (30%)",
        COALESCE(u."totalStreams", 0) as "Total Streaming",
        u."royaltyMonth" as "Periode Bulan",
        u.status as "Status Akun"
      FROM "User" u
      WHERE u.role = 'USER' AND COALESCE(u."royaltyBalance", 0) > 0
      ORDER BY u."royaltyBalance" DESC
    `).catch(() => [])) as any[];
    sheetName = "Laporan Royalti";
    filenamePrefix = "laporan_royalti";
  } else if (reportType === "RELEASES") {
    rows = (await prisma.$queryRawUnsafe(`
      SELECT 
        r.id as "ID Rilis",
        r.title as "Judul Lagu",
        r."primaryArtist" as "Artis Utama",
        r.genre as "Genre",
        r.status as "Status Rilis",
        COALESCE(r.upc, '-') as "UPC",
        TO_CHAR(r."createdAt", 'YYYY-MM-DD') as "Tanggal Diajukan"
      FROM "Release" r
      ORDER BY r."createdAt" DESC
    `).catch(() => [])) as any[];
    sheetName = "Katalog Rilis";
    filenamePrefix = "laporan_rilisan";
  } else if (reportType === "WITHDRAWALS") {
    rows = (await prisma.$queryRawUnsafe(`
      SELECT 
        w.id as "ID Withdraw",
        u.name as "Nama Artis",
        u.email as "Email",
        w."bankName" as "Bank",
        w."accountName" as "Nama Rekening",
        w."accountNumber" as "No Rekening",
        w.amount as "Nominal Penarikan (Rp)",
        w.status as "Status",
        TO_CHAR(w."createdAt", 'YYYY-MM-DD HH24:MI') as "Waktu Pengajuan"
      FROM "WithdrawRequest" w
      JOIN "User" u ON w."userId"::text = u.id::text
      ORDER BY w."createdAt" DESC
    `).catch(() => [])) as any[];
    sheetName = "Penarikan Dana";
    filenamePrefix = "laporan_penarikan";
  } else if (reportType === "CUSTOM" && customSqlQuery) {
    const cleanSql = customSqlQuery.replace(/--.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!cleanSql.toLowerCase().startsWith("select")) {
      throw new Error("Hanya SELECT query yang diperbolehkan.");
    }
    rows = (await prisma.$queryRawUnsafe(cleanSql).catch(() => [])) as any[];
    sheetName = "Data Custom";
    filenamePrefix = "ekspor_data";
  }

  const safeRows = serializeBigInt(rows);
  if (!safeRows || safeRows.length === 0) {
    throw new Error("Tidak ada data ditemukan untuk diekspor ke Excel.");
  }

  const ws = XLSX.utils.json_to_sheet(safeRows);
  const colWidths = Object.keys(safeRows[0]).map(key => ({
    wch: Math.max(key.length, ...safeRows.map((r: any) => String(r[key] || '').length)) + 4
  }));
  ws['!cols'] = colWidths;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);

  const outDir = path.join(process.cwd(), "public", "downloads");
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const fileName = `${filenamePrefix}_${Date.now()}.xlsx`;
  const filePath = path.join(outDir, fileName);
  XLSX.writeFile(wb, filePath);

  const downloadUrl = `/api/admin/assistant/download?file=${fileName}`;

  return {
    success: true,
    fileName,
    totalRows: safeRows.length,
    downloadUrl,
    message: `Laporan Excel berhasil dibuat (${safeRows.length} baris data)!\n\n📥 **[Download File Excel: ${fileName}](${downloadUrl})**`,
  };
}
