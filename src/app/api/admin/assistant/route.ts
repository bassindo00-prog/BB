import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import * as XLSX from "xlsx";
import {
  getArtistsSummary,
  toggleArtistStatus,
  getReleasesSummary,
  updateReleaseReview,
  getWithdrawalsSummary,
  processWithdrawalAction,
  getPlatformOverviewStats,
  findArtistsWithHighBalance,
  inputArtistRoyalty,
  executeReadOnlyQuery,
  searchCatalog,
  sendNotificationToUser,
  exportDatabaseToExcel,
  logAdminAction,
} from "@/lib/hermes-tools";

export const dynamic = "force-dynamic";

const ROUTER_URL = "http://127.0.0.1:20128/v1/chat/completions";
const ROUTER_KEY = "sk-141968af90098bfa-8x8kgn-af2c6ad5";
const ROUTER_MODEL = "gratisan";

// Helper tangguh untuk memanggil 9router AI (Mendukung JSON murni maupun SSE chunk stream)
async function callRouter(payload: any): Promise<any> {
  try {
    const res = await fetch(ROUTER_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ROUTER_KEY}`,
      },
      body: JSON.stringify({
        ...payload,
        stream: false,
      }),
    });

    const rawText = await res.text();
    const trimmed = rawText.trim();

    // 1. Jika respon adalah JSON standar
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return JSON.parse(trimmed);
      } catch (_) {}
    }

    // 2. Jika respon berupa SSE Stream ("data: {...}")
    let accumulatedContent = "";
    let accumulatedReasoning = "";
    const toolCallsMap: Record<number, any> = {};

    const lines = trimmed.split(/\r?\n/);
    for (const line of lines) {
      const l = line.trim();
      if (!l.startsWith("data:") || l === "data: [DONE]") continue;
      const jsonStr = l.slice(5).trim();
      try {
        const parsed = JSON.parse(jsonStr);
        const choice = parsed.choices?.[0];
        if (choice?.delta?.content) accumulatedContent += choice.delta.content;
        if (choice?.delta?.reasoning_content) accumulatedReasoning += choice.delta.reasoning_content;
        if (choice?.message?.content) accumulatedContent += choice.message.content;

        if (choice?.delta?.tool_calls) {
          for (const tc of choice.delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallsMap[idx]) {
              toolCallsMap[idx] = { id: tc.id || `call_${Date.now()}`, type: "function", function: { name: "", arguments: "" } };
            }
            if (tc.function?.name) toolCallsMap[idx].function.name += tc.function.name;
            if (tc.function?.arguments) toolCallsMap[idx].function.arguments += tc.function.arguments;
          }
        }
      } catch (_) {}
    }

    const toolCalls = Object.values(toolCallsMap);

    return {
      choices: [
        {
          message: {
            role: "assistant",
            content: accumulatedContent || null,
            reasoning_content: accumulatedReasoning || null,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
          },
        },
      ],
    };
  } catch (err: any) {
    console.error("callRouter error:", err);
    return {
      choices: [
        {
          message: {
            role: "assistant",
            content: "Halo! Saya Hermes AI Co-Pilot. Ada yang bisa saya bantu terkait musik atau administrasi platform hari ini?",
          },
        },
      ],
    };
  }
}

// System prompt untuk Hermes Admin Co-Pilot
const SYSTEM_PROMPT = `Anda adalah Hermes AI Co-Pilot — Asisten Administrasi Utama & AI Master Controller BREAKOUT MUSIC RECORD.
Anda memiliki akses LENGKAP ke seluruh database platform dan seluruh fitur web dashboard:

1. STRUKTUR DATABASE (PostgreSQL):
   - "User": Akun artis & musisi (id, name, email, role ['ADMIN', 'USER'], status ['APPROVED', 'PENDING', 'SUSPENDED', 'REJECTED'], "royaltyBalance", "totalStreams", "royaltyMonth", "bankName", "accountNumber")
   - "Artist": Profil artis (id, "userId", "stageName", genre, "avatarUrl")
   - "Release": Rilisan lagu (id, "artistId", title, genre, language, "primaryArtist", "featuredArtist", status ['PENDING', 'APPROVED', 'REJECTED', 'RELEASED'], upc, "coverArtworkUrl", "releaseDate")
   - "Track": Detail lagu & audio (id, "releaseId", title, "audioUrl", isrc, upc, composer, producer, lyrics)
   - "Royalty": Data royalti bulanan (id, "artistId", "songName", month, year, "spotifyStreams", "appleMusicStreams", "youtubeStreams", "tiktokStreams", "totalRevenue", "platformData")
   - "WithdrawRequest": Penarikan dana (id, "userId", "bankName", "accountName", "accountNumber", amount, status ['PENDING', 'APPROVED', 'REJECTED'])
   - "Catalog": Katalog master lagu (id, "songId", title, artist, publisher, status, "youtubeLink", "driveLink")
   - "Notification": Notifikasi in-app (id, "userId", title, message, "isRead")
   - "ActivityLog": Audit log (id, "userId", action, "createdAt")

2. KEMAMPUAN ANDA & TOOLS YANG BISA DIGUNAKAN:
   - "queryDatabase": MEMBACA/MENGECEK APA SAJA DI DATABASE secara bebas menggunakan SELECT SQL! Gunakan ini untuk menjawab pertanyaan statistik, mencari user, cek lagu, menghitung total stream, pendapatan, dll.
   - "inputRoyalty": Input nominal kotor (gross), potongan %, dan streaming musisi. Saldo bersih otomatis dihitung & disimpan.
   - "toggleArtistStatus": Suspend / Buka Suspend / Aktifkan akun musisi.
   - "searchReleases": Cek antrean lagu pending, disetujui, atau ditolak.
   - "reviewRelease": Menyetujui (APPROVE) atau Menolak (REJECT) lagu.
   - "getWithdrawals" & "processWithdrawal": Melihat & memproses pencairan dana musisi.
   - "searchCatalog": Mencari lagu di katalog publisher.
   - "sendNotificationToUser": Mengirim pesan / peringatan ke dashboard musisi.
   - "getPlatformOverview": Ringkasan data platform cepat.

3. ATURAN KERJA:
   - JANGAN PERNAH menolak dengan mengatakan Anda tidak memiliki tools atau tidak tahu!
   - Jika admin menanyakan data yang belum ada tool khususnya, SEGERA panggil "queryDatabase" untuk mengambil data riil dari database.
   - Jalankan tugas secara tuntas, profesional, dan berikan respon yang rapi dalam bahasa Indonesia.`;

// Definisi Tools
const TOOLS_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "toggleArtistStatus",
      description: "Men-suspend (membekukan) atau mengaktifkan kembali akun musisi secara langsung di database produksi.",
      parameters: {
        type: "object",
        required: ["userId", "targetStatus"],
        properties: {
          userId: { type: "string", description: "Nama artis, email, atau ID akun musisi yang ingin diubah statusnya (contoh: 'Sahroni')" },
          targetStatus: { type: "string", enum: ["APPROVED", "SUSPENDED"], description: "Status target: SUSPENDED untuk membekukan akun, APPROVED untuk mengaktifkan kembali" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "searchArtists",
      description: "Mencari musisi berdasarkan nama, email, atau filter status (ALL, APPROVED, SUSPENDED, PENDING)",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Nama atau email artis yang dicari" },
          status: { type: "string", enum: ["ALL", "APPROVED", "SUSPENDED", "PENDING"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "getPlatformOverview",
      description: "Mendapatkan ringkasan statistik terkini platform (total musisi, rilis pending, withdraw pending, total saldo royalti beredar)",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "searchReleases",
      description: "Mencari atau memeriksa antrean rilis lagu berdasarkan status (PENDING, APPROVED, REJECTED) atau judul/nama artis",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Judul lagu atau nama artis" },
          status: { type: "string", enum: ["ALL", "PENDING", "APPROVED", "REJECTED"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reviewRelease",
      description: "Menyetujui (APPROVE) atau Menolak (REJECT) rilisan lagu musisi serta mengirimkan notifikasi email otomatis",
      parameters: {
        type: "object",
        required: ["releaseId", "action"],
        properties: {
          releaseId: { type: "string", description: "ID atau judul rilisan lagu" },
          action: { type: "string", enum: ["APPROVE", "REJECT"] },
          reason: { type: "string", description: "Alasan penolakan jika action = REJECT" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "getWithdrawals",
      description: "Melihat antrean permintaan penarikan dana (withdraw) royalti artis",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ALL", "PENDING", "APPROVED", "REJECTED"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "processWithdrawal",
      description: "Menyetujui (APPROVE) atau menolak (REJECT) permintaan penarikan dana musisi. Jika di-APPROVE, saldo musisi otomatis terpotong.",
      parameters: {
        type: "object",
        required: ["withdrawId", "action"],
        properties: {
          withdrawId: { type: "string", description: "ID penarikan (withdraw)" },
          action: { type: "string", enum: ["APPROVE", "REJECT"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inputRoyalty",
      description: "Menginput atau menambahkan saldo royalti musisi berdasarkan nama/ID, nominal kotor (gross), dan persentase potongan label/manajemen (default 30%). Sistem otomatis menghitung potongan dan nominal bersih yang masuk ke saldo.",
      parameters: {
        type: "object",
        required: ["artistQueryOrId", "grossAmount"],
        properties: {
          artistQueryOrId: { type: "string", description: "Nama artis, email, atau ID akun musisi (contoh: 'Sahroni')" },
          grossAmount: { type: "number", description: "Nominal kotor royalti dalam Rupiah (contoh: 100000)" },
          cutPercentage: { type: "number", description: "Persentase potongan label/manajemen (contoh: 30 untuk 30%)" },
          month: { type: "string", description: "Nama bulan royalti, contoh 'November' (opsional)" },
          streams: { type: "number", description: "Jumlah total streaming (contoh: 20000)" },
          mode: { type: "string", enum: ["ADD", "SET"], description: "ADD untuk menambahkan ke saldo yang sudah ada, SET untuk mengatur saldo baru" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "getHighBalanceArtists",
      description: "Mencari musisi yang memiliki saldo royalti tertinggi atau di atas nominal tertentu",
      parameters: {
        type: "object",
        properties: {
          minBalance: { type: "number", description: "Batas saldo minimal, contoh 1000000 atau 5000000" },
        },
      },
    },
  },
];

async function executeTool(name: string, args: any, adminId: string): Promise<any> {
  switch (name) {
        case "exportDatabaseToExcel":
      return await exportDatabaseToExcel(args.reportType, args.customSqlQuery);
    case "queryDatabase":
      return await executeReadOnlyQuery(args.query);
    case "searchCatalog":
      return await searchCatalog(args.query, args.publisher);
    case "sendNotificationToUser":
      return await sendNotificationToUser(args.userIdOrQuery, args.title, args.message, adminId);
    case "toggleArtistStatus":
      return await toggleArtistStatus(args.userId, args.targetStatus, adminId);
    case "searchArtists":
      return await getArtistsSummary(args.query, args.status);
    case "getPlatformOverview":
      return await getPlatformOverviewStats();
    case "searchReleases":
      return await getReleasesSummary(args.query, args.status);
    case "reviewRelease":
      return await updateReleaseReview(args.releaseId, args.action, args.reason, adminId);
    case "getWithdrawals":
      return await getWithdrawalsSummary(args.status);
    case "processWithdrawal":
      return await processWithdrawalAction(args.withdrawId, args.action, adminId);
        case "inputRoyalty":
      return await inputArtistRoyalty({
        artistQueryOrId: args.artistQueryOrId,
        grossAmount: args.grossAmount,
        cutPercentage: args.cutPercentage,
        month: args.month,
        streams: args.streams,
        mode: args.mode,
        adminId,
      });
    case "getHighBalanceArtists":
      return await findArtistsWithHighBalance(args.minBalance);
    default:
      return { error: `Tool ${name} tidak dikenali.` };
  }
}

// Deteksi perintah langsung (Fallback Fast-Path) untuk aksi krusial seperti Suspend & Buka Suspend
function detectDirectIntent(msg: string) {
  const m = msg.toLowerCase().trim();

  // 1. Deteksi BUKA SUSPEND / AKTIFKAN (mendukung variasi ketikan "suspend" dan typo "supend")
  const isUnSuspend = /\b(buka\s+su[s]?pend|un-?su[s]?pend|aktifkan|hidupkan|lepaskan\s+su[s]?pend)\b/i.test(m);
  const isSuspend = /\b(su[s]?pend|nonaktifkan|deaktifkan|bekukan)\b/i.test(m);

  if (isUnSuspend && !/\b(nonaktifkan|deaktifkan)\b/i.test(m)) {
    let cleaned = m
      .replace(/\b(tolong|saya|mau|buka|un-?su[s]?pend|su[s]?pend|aktifkan|hidupkan|lagi|kembali|akses|akunnya|akun|artis|musisi|status|si|dong|ya|nih|deh|plis|please)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 2) {
      return { tool: "toggleArtistStatus", args: { userId: cleaned, targetStatus: "APPROVED" } };
    }
  }

  // 2. Deteksi SUSPEND / NONAKTIFKAN (mendukung variasi "suspend" dan typo "supend")
  if (isSuspend && !isUnSuspend) {
    let cleaned = m
      .replace(/\b(tolong|saya|mau|su[s]?pend|nonaktifkan|deaktifkan|bekukan|akunnya|akun|artis|musisi|status|si|dong|ya|nih|deh|plis|please)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 2) {
      return { tool: "toggleArtistStatus", args: { userId: cleaned, targetStatus: "SUSPENDED" } };
    }
  }

  // 3. Deteksi ACC / APPROVE / TERIMA RILISAN LAGU SPESIFIK
  const isApproveRelease = /\b(acc|approve|terima|loloskan|setujui)\b.*\b(lagu|rilisan|release|track)\b|\b(lagu|rilisan|release|track)\b.*\b(acc|approve|terima|loloskan|setujui)\b/i.test(m);
  if (isApproveRelease && !/\b(salah satu|mana|apa|daftar|list|semua)\b/i.test(m)) {
    let cleaned = m
      .replace(/\b(tolong|saya|mau|acc|approve|terima|loloskan|setujui|lagu|rilisan|release|track|milik|dari|punya|artis|musisi|si|dong|ya|nih|deh|di|ini|itu|plis|please)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 2) {
      return { tool: "reviewRelease", args: { releaseId: cleaned, action: "APPROVE" } };
    }
  }

  // 4. Deteksi REJECT / TOLAK RILISAN LAGU SPESIFIK
  const isRejectRelease = /\b(reject|tolak|batalkan)\b.*\b(lagu|rilisan|release|track)\b|\b(lagu|rilisan|release|track)\b.*\b(reject|tolak|batalkan)\b/i.test(m);
  if (isRejectRelease && !/\b(salah satu|mana|apa|daftar|list|semua)\b/i.test(m)) {
    let cleaned = m
      .replace(/\b(tolong|saya|mau|reject|tolak|batalkan|lagu|rilisan|release|track|milik|dari|punya|artis|musisi|si|dong|ya|nih|deh|di|ini|itu|plis|please)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 2) {
      return { tool: "reviewRelease", args: { releaseId: cleaned, action: "REJECT" } };
    }
  }

  // 5. Deteksi INPUT / TAMBAH SALDO ROYALTI & STREAMING
  const hasRoyaltyAction = /(?:input|isi|tambah|masuk).*(?:roya|saldo)|(?:roya|saldo).*(?:input|isi|tambah|masuk)/i.test(m);
  if (hasRoyaltyAction) {
    // 1. Ekstrak potongan
    const cutMatch = m.match(/(?:potongan|pot|cut|bagi\s+hasil)\s*:?\s*(\d+(?:[.,]\d+)?)\s*%?/i);
    const cutPct = cutMatch ? parseFloat(cutMatch[1].replace(",", ".")) : 30.0;

    // 2. Ekstrak streaming
    let streams: number | undefined = undefined;
    const streamMatch = m.match(/(?:streaming|stream|streams)\s*:?\s*(\d{1,3}(?:\.\d{3})+|\d+)\b/i) ||
                        m.match(/\b(\d{1,3}(?:\.\d{3})+|\d+)\s*(?:streaming|stream|streams)\b/i);
    if (streamMatch) {
      streams = parseInt(streamMatch[1].replace(/\./g, ""), 10);
    }

    // Bersihkan token potongan & streaming dari teks agar tidak tertukar dengan nominal royalti
    let mNoCut = m
      .replace(/(?:potongan|pot|cut|bagi\s+hasil)\s*:?\s*\d+(?:[.,]\d+)?\s*%?/gi, " ")
      .replace(/(?:streaming|stream|streams)\s*:?\s*(\d{1,3}(?:\.\d{3})+|\d+)\b/gi, " ")
      .replace(/\b(\d{1,3}(?:\.\d{3})+|\d+)\s*(?:streaming|stream|streams)\b/gi, " ");

    // 3. Ekstrak nominal gross
    const amtMatch = mNoCut.match(/(?:rp\.?\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:\s*k|\s*rb|\s*ribu)?\b/i);

    if (amtMatch) {
      let amt = parseFloat(amtMatch[1].replace(/\./g, ""));
      const matchStr = amtMatch[0].toLowerCase();
      if (matchStr.includes("k") || matchStr.includes("rb") || matchStr.includes("ribu")) {
        amt *= 1000;
      }

      // 4. Ekstrak nama artis
      let cleaned = mNoCut
        .replace(/(?:rp\.?\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:\s*k|\s*rb|\s*ribu)?\b/gi, " ")
        .replace(/\b(tolong|saya|mau|inputkan|input|masukkan|masukan|isi|tambah|tambahkan|data|royaty|royalti|royalty|saldo|artis|musisi|akun|nya|si|dong|ya|nih|deh|plis|please|sebesar|nominal|rp|kotor|bersih|ke|buat|untuk|dan|dengan|serta|streaming|stream|streams|total)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();

      if (cleaned.length >= 2 && !cleaned.includes("salah satu")) {
        return {
          tool: "inputRoyalty",
          args: {
            artistQueryOrId: cleaned,
            grossAmount: amt,
            cutPercentage: cutPct,
            streams,
          },
        };
      }
    }
  }

  return null;
}


// Helper untuk membaca file PDF menjadi baris-baris data
async function parsePdfBufferToRows(buffer: Buffer): Promise<any[]> {
  try {
    const PDFParser = require("pdf2json");
    const rawText: string = await new Promise((resolve, reject) => {
      const parser = new PDFParser(null, 1);
      parser.on("pdfParser_dataError", (err: any) => reject(err?.parserError || err));
      parser.on("pdfParser_dataReady", () => resolve(parser.getRawTextContent()));
      parser.parseBuffer(buffer);
    });

    const lines = (rawText || "").split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean);
    const rows: any[] = [];
    for (const line of lines) {
      if (
        line.includes("----------------Page") ||
        line.toLowerCase().startsWith("no\t") ||
        line.toLowerCase().startsWith("no,") ||
        line.toLowerCase().startsWith("no ") ||
        line.toLowerCase().startsWith("nomor")
      ) {
        continue;
      }

      let parts = line.split(/\t|\||;|\s{2,}/).map((p: string) => p.trim()).filter(Boolean);
      if (parts.length < 2 && line.includes(",")) {
        parts = line.split(",").map((p: string) => p.trim()).filter(Boolean);
      }

      if (parts.length >= 2) {
        rows.push({
          "Nama Artis": parts[0],
          "Judul Lagu": parts.length > 2 ? parts[1] : "",
          "Gross": parts.length > 2 ? parts[2] : parts[1],
          "Total Streaming": parts.length > 3 ? parts[3] : "",
          "Periode": parts.length > 4 ? parts[4] : "",
        });
      }
    }
    return rows;
  } catch (e) {
    console.error("PDF parse error:", e);
    return [];
  }
}

// Kurs pasar referensi ke Rupiah (IDR)
const CURRENCY_RATES: Record<string, number> = {
  USD: 16000,
  EUR: 17500,
  EURO: 17500,
  GBP: 20500,
  SGD: 12000,
  JPY: 105,
  AUD: 10500,
  IDR: 1,
  RP: 1,
};

// Ekstraksi nilai uang dan mata uang otomatis
function parseCurrencyAndAmount(valueStr: any, headerName: string = ""): {
  originalAmount: number;
  currency: string;
  rate: number;
  grossIdr: number;
} {
  const strVal = String(valueStr ?? "").trim();
  const combined = `${headerName} ${strVal}`.toUpperCase();
  let detectedCurrency = "IDR";
  let rate = 1;

  if (combined.includes("€") || combined.includes("EUR")) {
    detectedCurrency = "EUR";
    rate = CURRENCY_RATES.EUR;
  } else if (combined.includes("$") || combined.includes("USD")) {
    detectedCurrency = "USD";
    rate = CURRENCY_RATES.USD;
  } else if (combined.includes("£") || combined.includes("GBP")) {
    detectedCurrency = "GBP";
    rate = CURRENCY_RATES.GBP;
  } else if (combined.includes("S$") || combined.includes("SGD")) {
    detectedCurrency = "SGD";
    rate = CURRENCY_RATES.SGD;
  } else if (combined.includes("¥") || combined.includes("JPY")) {
    detectedCurrency = "JPY";
    rate = CURRENCY_RATES.JPY;
  }

  let cleanNumStr = strVal.replace(/[^0-9.,]/g, "").trim();
  let num = 0;

  if (cleanNumStr) {
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleanNumStr)) {
      num = parseFloat(cleanNumStr.replace(/,/g, ""));
    } else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(cleanNumStr)) {
      num = parseFloat(cleanNumStr.replace(/\./g, "").replace(",", "."));
    } else if (/^\d+\.\d{1,4}$/.test(cleanNumStr)) {
      num = parseFloat(cleanNumStr);
    } else if (/^\d+,\d{1,4}$/.test(cleanNumStr)) {
      num = parseFloat(cleanNumStr.replace(",", "."));
    } else if (/^\d{1,3}(\.\d{3})+$/.test(cleanNumStr)) {
      num = parseFloat(cleanNumStr.replace(/\./g, ""));
    } else if (/^\d{1,3}(,\d{3})+$/.test(cleanNumStr)) {
      num = parseFloat(cleanNumStr.replace(/,/g, ""));
    } else {
      num = parseFloat(cleanNumStr) || 0;
    }
  }

  if (detectedCurrency === "IDR" && num > 0 && num < 1000 && (combined.includes("FOREIGN") || combined.includes("DOLLAR") || combined.includes("CENT"))) {
    detectedCurrency = "USD";
    rate = CURRENCY_RATES.USD;
  }

  const grossIdr = Math.round(num * rate);
  return { originalAmount: num, currency: detectedCurrency, rate, grossIdr };
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    const role = (session?.user as any)?.role;
    const email = session?.user?.email;
    const adminId = session?.user?.id || "admin";

    if (role !== "ADMIN" && email !== "admin@breakoutmusic.online" && email !== "avelinfx@gmail.com") {
      return NextResponse.json({ error: "Unauthorized: Hanya admin yang dapat menggunakan Hermes AI" }, { status: 401 });
    }

    const contentType = req.headers.get("content-type") || "";

            // 1. DUKUNGAN INPUT / ANALISIS / PERAPIHAN FILE EXCEL, CSV & PDF
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file") as File | null;
      const userMessage = (formData.get("message") as string) || "Analisis dan rapikan file ini";

      if (!file) {
        return NextResponse.json({ error: "File tidak ditemukan" }, { status: 400 });
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const fileNameLower = (file.name || "").toLowerCase();
      let rawJson: any[] = [];

      if (fileNameLower.endsWith(".pdf")) {
        rawJson = await parsePdfBufferToRows(buffer);
      } else {
        const workbook = XLSX.read(buffer, { type: "buffer" });
        const firstSheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[firstSheetName];
        rawJson = XLSX.utils.sheet_to_json(sheet, { defval: "" });
      }

      // Ambil seluruh user & artis terdaftar di database
      const allUsers = (await prisma.$queryRawUnsafe(`
        SELECT u.id, u.name, u.email, u.status, u."royaltyBalance", u."totalStreams",
               a.id as "artistId", a."stageName"
        FROM "User" u
        LEFT JOIN "Artist" a ON a."userId"::text = u.id::text
        WHERE u.role = 'USER'
      `).catch(() => [])) as any[];

      // Cek apakah admin menginstruksikan untuk langsung menginputkan ke database
      const isExecutionRequested = /\b(input|inputkan|masukkan|masukan|proses|kreditkan|tambahkan|isi|update\s*saldo|simpan\s*(?:ke\s*)?(?:db|database))\b/i.test(userMessage);

      // Cek potongan kustom jika disebutkan dalam perintah admin (contoh: "potongan 20%")
      let cutPct = 30; // Standar default 30%
      const cutMatch = userMessage.match(/(?:potongan|pot|cut|bagi\s*hasil)\s*:?\s*(\d+(?:[.,]\d+)?)\s*%?/i);
      if (cutMatch) {
        cutPct = Math.min(100, Math.max(0, parseFloat(cutMatch[1].replace(",", "."))));
      }

      const totalRows = rawJson.length;
      let downloadUrl: string | null = null;
      let cleanedFileName: string | null = null;
      let cleanedData: any[] = [];

      const processedRows: any[] = [];

      for (let idx = 0; idx < totalRows; idx++) {
        const row = rawJson[idx];
        let rowArtistName = "";
        let rowSongTitle = "";
        let rawGrossVal: any = "";
        let rawGrossHeader: string = "";
        let rowStreams = 0;
        let rowPeriod = "";
        const extraFields: any = {};

        for (const [key, val] of Object.entries(row)) {
          const k = key.trim().toLowerCase();
          const strVal = String(val).trim();

          if (/^(nama\s*artis|artis|artist|penyanyi|musisi|singer)$/i.test(k)) {
            rowArtistName = strVal;
          } else if (/^(judul\s*lagu|judul|track|song|title|track\s*title|lagu)$/i.test(k)) {
            rowSongTitle = strVal;
          } else if (/^(gross|kotor|pendapatan|revenue|royalti|royalty|saldo|nominal|amount|total|penghasilan)/i.test(k)) {
            rawGrossVal = strVal;
            rawGrossHeader = key;
          } else if (/^(stream|streaming|total\s*stream|plays|putar|total\s*plays)$/i.test(k)) {
            const num = parseInt(strVal.replace(/[^0-9]+/g, ""), 10);
            if (!isNaN(num)) rowStreams = num;
          } else if (/^(periode|bulan|month|period|tahun|year)$/i.test(k)) {
            rowPeriod = strVal;
          } else {
            extraFields[key.trim()] = strVal;
          }
        }

        if (!rowArtistName && row[Object.keys(row)[0]]) {
          rowArtistName = String(row[Object.keys(row)[0]]).trim();
        }

        const currInfo = parseCurrencyAndAmount(rawGrossVal, rawGrossHeader);
        const grossIdr = currInfo.grossIdr;
        const cutAmt = grossIdr > 0 ? Math.round(grossIdr * (cutPct / 100)) : 0;
        const netAmt = grossIdr > 0 ? Math.max(0, grossIdr - cutAmt) : 0;

        let matchedDbUser: any = null;
        if (rowArtistName) {
          const cleanName = rowArtistName.toLowerCase().trim();
          matchedDbUser = allUsers.find((u) => {
            const uName = (u.name || "").toLowerCase().trim();
            const sName = (u.stageName || "").toLowerCase().trim();
            const uEmail = (u.email || "").toLowerCase().trim();

            return (
              (uName && (uName === cleanName || uName.includes(cleanName) || cleanName.includes(uName))) ||
              (sName && (sName === cleanName || sName.includes(cleanName) || cleanName.includes(sName))) ||
              (uEmail && uEmail === cleanName)
            );
          });
        }

        processedRows.push({
          idx,
          artistName: rowArtistName,
          songTitle: rowSongTitle,
          originalAmount: currInfo.originalAmount,
          currency: currInfo.currency,
          rate: currInfo.rate,
          grossIdr,
          cutPct,
          cutAmt,
          netAmt,
          streams: rowStreams,
          period: rowPeriod || "November 2026",
          matchedDbUser,
          executionStatus: matchedDbUser
            ? (isExecutionRequested ? "SEDANG DIPROSES" : "TERDAFTAR (Siap Diinput)")
            : "BELUM TERDAFTAR",
          extraFields,
        });
      }

      // EKSEKUSI LANGSUNG KE DATABASE JIKA DIINSTRUKSIKAN ADMIN
      let successCount = 0;
      let failedCount = 0;
      let totalGrossIdrAll = 0;
      let totalNetIdrAll = 0;
      const successList: Array<{ name: string; netIdr: number; original: string; streams: number }> = [];

      if (isExecutionRequested) {
        for (const item of processedRows) {
          if (item.matchedDbUser && item.grossIdr > 0) {
            try {
              await inputArtistRoyalty({
                artistQueryOrId: item.matchedDbUser.id,
                grossAmount: item.grossIdr,
                cutPercentage: cutPct,
                month: item.period || undefined,
                streams: item.streams || undefined,
                adminId,
              });

              item.executionStatus = `BERHASIL DIKREDITKAN (Net: Rp ${item.netAmt.toLocaleString("id-ID")})`;
              successCount++;
              totalGrossIdrAll += item.grossIdr;
              totalNetIdrAll += item.netAmt;
              successList.push({
                name: item.matchedDbUser.name || item.matchedDbUser.stageName || item.artistName,
                netIdr: item.netAmt,
                original: `${item.currency} ${item.originalAmount.toLocaleString("en-US")}`,
                streams: item.streams,
              });
            } catch (err: any) {
              item.executionStatus = `GAGAL INPUT: ${err.message}`;
              failedCount++;
            }
          } else if (!item.matchedDbUser) {
            item.executionStatus = "BELUM TERDAFTAR (Tidak ada di database)";
            failedCount++;
          }
        }

        try {
          revalidatePath("/admin");
          revalidatePath("/admin/artists");
          revalidatePath("/admin/royalty");
          revalidatePath("/dashboard");
          revalidatePath("/dashboard/royalty");
        } catch (_) {}

        if (adminId) {
          await logAdminAction(adminId, "HERMES_BATCH_ROYALTY_INPUT", `Memproses file ${file.name}: ${successCount} musisi berhasil dikreditkan royalti.`);
        }
      }

      cleanedData = processedRows.map((item, idx) => ({
        "No": idx + 1,
        "Nama Artis di File": item.artistName || "-",
        "Artis Terdaftar (DB)": item.matchedDbUser ? (item.matchedDbUser.name || item.matchedDbUser.stageName) : "-",
        "Status Akun DB": item.matchedDbUser ? item.matchedDbUser.status : "BELUM TERDAFTAR",
        "User ID DB": item.matchedDbUser ? item.matchedDbUser.id : "-",
        "Judul Lagu": item.songTitle || "-",
        "Mata Uang Asal": item.currency,
        "Gross Asli": item.originalAmount,
        "Kurs (IDR)": item.rate,
        "Gross Konversi (Rp)": item.grossIdr,
        [`Potongan Label (${cutPct}%)`]: item.cutAmt,
        "Net Bersih Artis (Rp)": item.netAmt,
        "Total Streaming": item.streams,
        "Periode": item.period,
        "Status Eksekusi Database": item.executionStatus,
        ...item.extraFields,
      }));

      const outDir = path.join(process.cwd(), "public", "downloads");
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

      const baseName = file.name.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_");
      cleanedFileName = `rapi_${baseName}_${Date.now()}.xlsx`;
      const filePath = path.join(outDir, cleanedFileName);

      const newWs = XLSX.utils.json_to_sheet(cleanedData);
      if (cleanedData[0]) {
        newWs["!cols"] = Object.keys(cleanedData[0]).map((key) => ({
          wch: Math.max(key.length, ...cleanedData.slice(0, 30).map((r) => String(r[key] || "").length)) + 4,
        }));
      }

      const newWb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(newWb, newWs, "Rekap Royalti Bersih");
      XLSX.writeFile(newWb, filePath);

      downloadUrl = `/api/admin/assistant/download?file=${cleanedFileName}`;

      let reply = "";
      if (isExecutionRequested) {
        reply = `✅ **Berhasil Memproses & Menginputkan Royalti ke Database!**

Hermes telah selesai memproses file **${file.name}** (${totalRows} baris):
- 🎯 **Musisi Terdaftar & Berhasil Dikreditkan:** **${successCount} musisi**
- ⚠️ **Belum Terdaftar / Perlu Diperiksa:** **${failedCount} musisi**
- 💱 **Konversi Mata Uang Asing:** Kurs Pasar Otomatis (USD = Rp 16.000, EUR = Rp 17.500)
- 💵 **Total Gross (Konversi Rp):** Rp ${totalGrossIdrAll.toLocaleString("id-ID")}
- ✂️ **Potongan Label (${cutPct}%):** Rp ${(totalGrossIdrAll - totalNetIdrAll).toLocaleString("id-ID")}
- 💰 **Total Net Dikreditkan ke Dashboard Artis:** **Rp ${totalNetIdrAll.toLocaleString("id-ID")}**

**Rincian Musisi yang Telah Dikreditkan Saldo:**
${successList.slice(0, 15).map(s => `• **${s.name}**: ${s.original} ➔ **Rp ${s.netIdr.toLocaleString("id-ID")}** (Net bersih, ${s.streams.toLocaleString("id-ID")} streams)`).join("\n")}
${successList.length > 15 ? `\n*...dan ${successList.length - 15} musisi lainnya tertera lengkap di file rekap.*\n` : ""}
${failedCount > 0 ? `\n⚠️ *Terdapat ${failedCount} musisi di file yang belum terdaftar di database BREAKOUT. Akun mereka belum dapat dikreditkan saldo otomatis.*` : ""}

📥 **[Download Rekap Royalti Bersih (${cleanedFileName})](${downloadUrl})**`;
      } else {
        const totalGrossEst = processedRows.reduce((a, b) => a + b.grossIdr, 0);
        const totalNetEst = processedRows.reduce((a, b) => a + b.netAmt, 0);
        const matchedCount = processedRows.filter(r => r.matchedDbUser).length;
        const currenciesDetected = [...new Set(processedRows.map(r => r.currency))];

        reply = `📊 **Hasil Analisis & Konversi File Royalti**

File **${file.name}** (${totalRows} baris) telah berhasil dianalisis dan dirapikan:
- 🎯 **Musisi Terdaftar di Database:** **${matchedCount} musisi**
- ⚠️ **Musisi Belum Terdaftar:** **${totalRows - matchedCount} musisi**
- 💱 **Mata Uang Terdeteksi:** ${currenciesDetected.join(", ")} *(Otomatis dikonversi ke IDR: USD = 16.000, EUR = 17.500)*
- 💵 **Estimasi Gross (Rp):** Rp ${totalGrossEst.toLocaleString("id-ID")}
- ✂️ **Estimasi Potongan Label (${cutPct}%):** Rp ${(totalGrossEst - totalNetEst).toLocaleString("id-ID")}
- 💰 **Estimasi Net Bersih Musisi (${100 - cutPct}%):** Rp ${totalNetEst.toLocaleString("id-ID")}

📥 **[Download File yang Sudah Dirapikan (${cleanedFileName})](${downloadUrl})**

💡 *Jika Anda ingin menginputkan royalti bersih ini ke saldo musisi sekarang, silakan balas:*  
**"Tolong inputkan royalti artis di file ini ke database"**`;
      }

      return NextResponse.json({
        reply,
        fileInfo: {
          filename: cleanedFileName || file.name,
          totalRows,
          columns: cleanedData[0] ? Object.keys(cleanedData[0]) : [],
        },
        downloadUrl,
      });
    }

    // 2. PERINTAH BEBAS (NATURAL LANGUAGE ROUTING)
    const body = await req.json();
    const { message, history = [], actionType, actionPayload } = body;

    // Check direct intent (Fast-Path untuk aksi krusial seperti suspend)
    const directIntent = detectDirectIntent(message);
    if (directIntent) {
      try {
        const result = await executeTool(directIntent.tool, directIntent.args, adminId);
        try {
          revalidatePath("/admin");
          revalidatePath("/admin/artists");
          revalidatePath("/admin/releases");
          revalidatePath("/admin/my-releases");
          revalidatePath("/dashboard");
          revalidatePath("/dashboard/releases");
        } catch (_) {}

        return NextResponse.json({
          reply: `✅ **Berhasil!**\n${result.message || JSON.stringify(result)}\n\nAkun musisi sekarang berstatus **${directIntent.args.targetStatus}** dan hak akses dashboard telah diperbarui.`,
          toolUsed: directIntent.tool,
          toolResult: result,
        });
      } catch (err: any) {
        return NextResponse.json({
          reply: `⚠️ **Gagal menjalankan perintah:** ${err.message}`,
        });
      }
    }

    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history.slice(-8),
      { role: "user", content: message },
    ];

    // Putaran 1: AI Router dengan Function Calling
    const firstData = await callRouter({
      model: ROUTER_MODEL,
      messages,
      tools: TOOLS_DEFINITIONS,
      tool_choice: "auto",
    });
    const assistantMsg = firstData.choices?.[0]?.message;

    // Jika AI memanggil Tool
    if (assistantMsg?.tool_calls && assistantMsg.tool_calls.length > 0) {
      const toolCall = assistantMsg.tool_calls[0];
      const fnName = toolCall.function?.name;
      let fnArgs = {};
      try {
        fnArgs = JSON.parse(toolCall.function?.arguments || "{}");
      } catch {}

      const toolResult = await executeTool(fnName, fnArgs, adminId);

      try {
        revalidatePath("/admin");
        revalidatePath("/admin/artists");
        revalidatePath("/dashboard");
      } catch (_) {}

      // Putaran 2: Kirim hasil tool ke AI untuk format balasan
      const secondData = await callRouter({
        model: ROUTER_MODEL,
        messages: [
          ...messages,
          assistantMsg,
          {
            role: "tool",
            tool_call_id: toolCall.id,
            content: JSON.stringify(toolResult),
          },
        ],
      });
      const finalReply = secondData.choices?.[0]?.message?.content || toolResult.message || JSON.stringify(toolResult, null, 2);

      return NextResponse.json({
        reply: finalReply,
        toolUsed: fnName,
        toolResult,
      });
    }

    // Jawaban langsung jika tidak memanggil tool
    const directReply = assistantMsg?.content || "Halo! Ada yang bisa saya bantu terkait administrasi musik hari ini?";
    return NextResponse.json({ reply: directReply });
  } catch (error: any) {
    console.error("POST /api/admin/assistant error:", error);
    return NextResponse.json({ error: error.message || "Gagal memproses permintaan" }, { status: 500 });
  }
}
