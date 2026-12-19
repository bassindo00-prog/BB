import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

interface AppVersionPayload {
  versionCode: number;
  versionName: string;
  apkUrl: string;
  releaseNotes: string;
  forceUpdate: boolean;
  updatedAt?: string;
}

const DEFAULT_VERSION: AppVersionPayload = {
  versionCode: Number(process.env.APP_VERSION_CODE || 1),
  versionName: process.env.APP_VERSION_NAME || "1.0.0",
  apkUrl:
    process.env.APP_APK_URL ||
    "https://assets.breakoutmusicrecord.com/app/breakout-latest.apk",
  releaseNotes:
    process.env.APP_RELEASE_NOTES ||
    "Versi terbaru Breakout Music dengan dukungan upload audio hingga 150 MB.",
  forceUpdate: process.env.APP_FORCE_UPDATE === "true",
};

async function ensureAppVersionTable() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS app_version_config (
      id TEXT PRIMARY KEY,
      version_code INT NOT NULL DEFAULT 1,
      version_name TEXT NOT NULL DEFAULT '1.0.0',
      apk_url TEXT NOT NULL DEFAULT '',
      release_notes TEXT NOT NULL DEFAULT '',
      force_update BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

export async function GET() {
  try {
    let row: any = null;
    try {
      const rows = (await prisma.$queryRawUnsafe(
        `SELECT version_code, version_name, apk_url, release_notes, force_update, updated_at
         FROM app_version_config
         WHERE id = 'android_main'
         LIMIT 1`
      )) as any[];
      row = rows?.[0] || null;
    } catch {
      // Table not created yet — fall back to defaults cleanly
      row = null;
    }

    if (!row) {
      return NextResponse.json({
        ok: true,
        ...DEFAULT_VERSION,
      });
    }

    return NextResponse.json({
      ok: true,
      versionCode: Number(row.version_code) || DEFAULT_VERSION.versionCode,
      versionName: String(row.version_name || DEFAULT_VERSION.versionName),
      apkUrl: String(row.apk_url || DEFAULT_VERSION.apkUrl),
      releaseNotes: String(row.release_notes || DEFAULT_VERSION.releaseNotes),
      forceUpdate: Boolean(row.force_update),
      updatedAt: row.updated_at,
    });
  } catch (error: any) {
    console.error("GET /api/app-version error:", error);
    return NextResponse.json({
      ok: true,
      ...DEFAULT_VERSION,
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    const role = (session?.user as any)?.role;
    if (!session?.user?.id || role !== "ADMIN") {
      return NextResponse.json({ ok: false, error: "Forbidden: Admin only" }, { status: 403 });
    }

    const body = await req.json();
    const versionCode = parseInt(String(body.versionCode || "1"), 10);
    const versionName = String(body.versionName || "1.0.0").trim();
    const apkUrl = String(body.apkUrl || "").trim();
    const releaseNotes = String(body.releaseNotes || "").trim();
    const forceUpdate = Boolean(body.forceUpdate);

    if (isNaN(versionCode) || versionCode < 1) {
      return NextResponse.json(
        { ok: false, error: "versionCode harus angka positif (misal: 2)" },
        { status: 400 }
      );
    }
    if (!apkUrl || !apkUrl.startsWith("http")) {
      return NextResponse.json(
        { ok: false, error: "apkUrl wajib berupa link HTTPS yang valid" },
        { status: 400 }
      );
    }

    await ensureAppVersionTable();
    await prisma.$executeRawUnsafe(
      `INSERT INTO app_version_config (id, version_code, version_name, apk_url, release_notes, force_update, updated_at)
       VALUES ('android_main', $1, $2, $3, $4, $5, NOW())
       ON CONFLICT (id) DO UPDATE SET
         version_code = EXCLUDED.version_code,
         version_name = EXCLUDED.version_name,
         apk_url = EXCLUDED.apk_url,
         release_notes = EXCLUDED.release_notes,
         force_update = EXCLUDED.force_update,
         updated_at = NOW()`,
      versionCode,
      versionName,
      apkUrl,
      releaseNotes,
      forceUpdate
    );

    return NextResponse.json({
      ok: true,
      versionCode,
      versionName,
      apkUrl,
      releaseNotes,
      forceUpdate,
    });
  } catch (error: any) {
    console.error("POST /api/app-version error:", error);
    return NextResponse.json(
      { ok: false, error: error?.message || "Gagal menyimpan versi aplikasi" },
      { status: 500 }
    );
  }
}
