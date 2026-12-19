import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import * as XLSX from "xlsx";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

interface CatalogImportItem {
  songId: string;
  title: string;
  artist: string;
  publisher: string;
  status: string;
  youtubeLink: string | null;
  driveLink: string | null;
}

let cachedKnownLinks: {
  bySongId: Record<string, string>;
  byTitleArtist: Record<string, string>;
} | null = null;

function getKnownLinks() {
  if (cachedKnownLinks) return cachedKnownLinks;
  try {
    const p = path.join(process.cwd(), "src/app/api/catalog/import/known-links.json");
    if (fs.existsSync(p)) {
      cachedKnownLinks = JSON.parse(fs.readFileSync(p, "utf8"));
      return cachedKnownLinks!;
    }
  } catch (e) {
    console.warn("Could not load known-links.json:", e);
  }
  cachedKnownLinks = { bySongId: {}, byTitleArtist: {} };
  return cachedKnownLinks;
}

function normKey(s: string): string {
  return (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isNonEmptyVal(s: string | null | undefined): boolean {
  if (!s) return false;
  const t = s.trim();
  return Boolean(t) && !/^[-–—]+$/.test(t);
}

function normalizePublisherName(pub: string): string {
  const trimmed = (pub || "").replace(/\s+/g, " ").trim();
  const upper = trimmed.toUpperCase();
  if (upper === "PT. SONY MUSIC PUBLISHING" || upper === "SONY MUSIC PUBLISHING INDONESIA") {
    return "PT. Sony Music Publishing Indonesia";
  }
  if (upper === "PT WIRAYUDA SWARATAMA JEK" || upper === "PUSTAKA JEKA") {
    return "PT WIRAYUDA SWARATAMA JEKA (PUSTAKA JEKA)";
  }
  if (upper === "PT. ROYAL PUBLIKASI MUSIK" || upper === "RPM") {
    return "PT. Royal Publikasi Musikindo";
  }
  if (upper === "SCM" || upper === "PUBLISHER: SCM") {
    return "PT Star Cipta Musikindo";
  }
  if (upper === "NADAKU MUSIK") {
    return "PT Nadaku Musik";
  }
  if (upper === "PRODIGI") {
    return "Proaktif Digital Kreasi";
  }
  if (upper === "18 MUSIK") {
    return "Delapan Belas Musik";
  }
  if (upper === "GAJAH MADA PUBLISHING") {
    return "PT. Gajah Mada Publishing";
  }
  return trimmed;
}

function extractUrlsFromValues(values: string[]): { youtubeLink: string | null; driveLink: string | null } {
  let youtubeLink: string | null = null;
  let driveLink: string | null = null;

  const ytRegex = /((?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/[^\s|,;"'<>]+|youtu\.be\/[^\s|,;"'<>]+))/i;
  const driveRegex = /((?:https?:\/\/)?(?:drive\.google\.com|docs\.google\.com)\/[^\s|,;"'<>]+)/i;

  for (const raw of values) {
    if (!raw || typeof raw !== "string") continue;
    const str = raw.trim();
    if (!youtubeLink) {
      const m = str.match(ytRegex);
      if (m) {
        let candidate = m[1].replace(/[.,;)\]'"]+$/, "");
        if (!/^https?:\/\//i.test(candidate)) {
          candidate = `https://${candidate}`;
        }
        if (
          !candidate.includes("..") &&
          !candidate.includes("/results?search_query=") &&
          !candidate.endsWith("/watch") &&
          !candidate.endsWith("watch?v=") &&
          !candidate.endsWith("youtu.be/")
        ) {
          youtubeLink = candidate;
        }
      }
    }
    if (!driveLink) {
      const m = str.match(driveRegex);
      if (m) {
        let candidate = m[1].replace(/[.,;)\]'"]+$/, "");
        if (!/^https?:\/\//i.test(candidate)) {
          candidate = `https://${candidate}`;
        }
        if (!candidate.includes("..")) {
          driveLink = candidate;
        }
      }
    }
  }

  return { youtubeLink, driveLink };
}

function resolveYoutubeLink(
  extractedYt: string | null,
  songId: string,
  title: string,
  artist: string
): string | null {
  if (extractedYt && !extractedYt.includes("..")) return extractedYt;
  const known = getKnownLinks();
  const sid = (songId || "").trim().toUpperCase();
  if (sid && known.bySongId[sid]) return known.bySongId[sid];
  const nt = normKey(title);
  const na = normKey(artist);
  if (nt && na && known.byTitleArtist[`${nt}|${na}`]) {
    return known.byTitleArtist[`${nt}|${na}`];
  }
  if (nt && known.byTitleArtist[`${nt}|-`]) {
    return known.byTitleArtist[`${nt}|-`];
  }
  return null;
}

type ColRole =
  | "no"
  | "songId"
  | "pubSongId"
  | "title"
  | "artist"
  | "composer"
  | "publisher"
  | "status"
  | "youtube"
  | "drive"
  | "other";

function classifyHeader(h: string): ColRole {
  const norm = h.toLowerCase().replace(/\s+/g, " ").trim();
  if (!norm) return "other";
  if (norm === "no" || norm === "no." || norm === "nomor" || norm === "#") return "no";
  if (norm.includes("publisher song id")) return "pubSongId";
  if (
    norm.includes("song id") ||
    norm.includes("id lagu") ||
    norm.includes("id ciptaan") ||
    norm.includes("creates song id") ||
    norm.includes("creats song id") ||
    norm.includes("kode lagu") ||
    norm === "id" ||
    norm === "kode"
  ) {
    return "songId";
  }
  if (
    norm.includes("youtube") ||
    norm.includes("link yt") ||
    norm.includes("yt /") ||
    norm.includes("yt link") ||
    norm.includes("video") ||
    norm.includes("referensi")
  ) {
    return "youtube";
  }
  if (
    norm.includes("drive") ||
    norm.includes("audio") ||
    norm.includes("file") ||
    norm.includes("link") ||
    norm.includes("url") ||
    norm.includes("tautan")
  ) {
    return "drive";
  }
  if (norm.includes("title") || norm.includes("judul") || norm.includes("lagu") || norm === "song") {
    return "title";
  }
  if (
    norm.includes("vokal") ||
    norm.includes("artis") ||
    norm.includes("artist") ||
    norm.includes("performer") ||
    norm.includes("penyanyi") ||
    norm.includes("singer")
  ) {
    return "artist";
  }
  if (
    norm.includes("composer") ||
    norm.includes("komposer") ||
    norm.includes("pencipta") ||
    norm.includes("ciptaan") ||
    norm.includes("author")
  ) {
    return "composer";
  }
  if (norm.includes("publisher") || norm.includes("penerbit") || norm.includes("label")) {
    return "publisher";
  }
  if (norm.includes("status") || norm.includes("aktif")) {
    return "status";
  }
  return "other";
}

function extractItemsFromRows2D(rows2D: any[][], fallbackPublisher: string): CatalogImportItem[] {
  const results: CatalogImportItem[] = [];
  if (!rows2D || rows2D.length === 0) return results;

  let headerRowIdx = -1;
  let colRoles: ColRole[] = [];

  for (let i = 0; i < Math.min(rows2D.length, 25); i++) {
    const row = rows2D[i];
    if (!Array.isArray(row)) continue;
    const nonEmpty = row.map((c) => String(c ?? "").trim()).filter(Boolean);
    if (nonEmpty.length < 2) continue;

    const roles = row.map((c) => classifyHeader(String(c ?? "")));
    const hasTitle = roles.includes("title");
    const hasOtherKey =
      roles.includes("songId") ||
      roles.includes("artist") ||
      roles.includes("composer") ||
      roles.includes("publisher");

    if (hasTitle && hasOtherKey) {
      headerRowIdx = i;
      colRoles = roles;
      break;
    }
  }

  const startRow = headerRowIdx >= 0 ? headerRowIdx + 1 : 0;

  for (let r = startRow; r < rows2D.length; r++) {
    const row = rows2D[r];
    if (!Array.isArray(row)) continue;
    const strValues = row.map((c) => String(c ?? "").replace(/\s+/g, " ").trim());
    const nonEmpty = strValues.filter(Boolean);
    if (nonEmpty.length < 2) continue;

    if (headerRowIdx >= 0) {
      const rolesCheck = strValues.map((c) => classifyHeader(c));
      if (rolesCheck.includes("title") && (rolesCheck.includes("songId") || rolesCheck.includes("publisher"))) {
        continue;
      }
    }

    let songId = "";
    let pubSongId = "";
    let title = "";
    let artist = "";
    let composer = "";
    let publisher = "";
    let status = "Aktif";
    const urlCandidates: string[] = [];

    if (headerRowIdx >= 0) {
      for (let c = 0; c < strValues.length; c++) {
        const val = strValues[c];
        if (!val) continue;
        const role = colRoles[c] || "other";
        if (role === "songId" && !songId) {
          songId = val.split(/\s+/)[0];
        } else if (role === "pubSongId" && !pubSongId) {
          pubSongId = val.split(/\s+/)[0];
        } else if (role === "title" && !title) {
          title = val;
        } else if (role === "artist" && !artist) {
          artist = val;
        } else if (role === "composer" && !composer) {
          composer = val;
        } else if (role === "publisher" && !publisher) {
          publisher = val;
        } else if (role === "status") {
          status = val;
        } else if (role === "youtube" || role === "drive") {
          urlCandidates.push(val);
        }
      }
    } else {
      const filtered = nonEmpty.filter((v) => !/^\d+(\.0)?$/.test(v));
      if (filtered.length >= 2) {
        if (/^[A-Z0-9_-]{4,20}$/i.test(filtered[0]) && /\d/.test(filtered[0])) {
          songId = filtered[0];
          title = filtered[1] || "";
          artist = filtered[2] || "-";
          publisher = filtered[3] || fallbackPublisher;
        } else {
          title = filtered[0] || "";
          artist = filtered[1] || "-";
          publisher = filtered[2] || fallbackPublisher;
        }
      }
    }

    if (/^\d+(\.0)?$/.test(songId)) songId = "";
    if (!songId && pubSongId && !/^\d+(\.0)?$/.test(pubSongId)) {
      songId = pubSongId;
    }

    if (!title || title === "-" || title.toLowerCase() === "judul lagu" || title.toLowerCase() === "song title") {
      continue;
    }

    const finalArtist = isNonEmptyVal(artist)
      ? artist
      : isNonEmptyVal(composer)
      ? composer
      : "-";
    const finalPublisher = normalizePublisherName(
      isNonEmptyVal(publisher) ? publisher : fallbackPublisher || "Breakout Music"
    );
    const finalStatus =
      status && status.toLowerCase().includes("review")
        ? "Review"
        : status && status.toLowerCase().includes("non")
        ? "Nonaktif"
        : "Aktif";

    const { youtubeLink: rawYt, driveLink } = extractUrlsFromValues([...urlCandidates, ...strValues]);

    let finalSongId = songId.replace(/\s+/g, "").trim();
    if (!finalSongId || finalSongId === "-") {
      const pubPrefix = finalPublisher.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4) || "CAT";
      const titlePrefix = title.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6) || "SONG";
      finalSongId = `${pubPrefix}-${titlePrefix}-${results.length + 1}`;
    }

    const youtubeLink = resolveYoutubeLink(rawYt, finalSongId, title, finalArtist);

    results.push({
      songId: finalSongId,
      title,
      artist: finalArtist,
      publisher: finalPublisher,
      status: finalStatus,
      youtubeLink,
      driveLink,
    });
  }

  return results;
}

function extractItemsFromExcelWorkbook(workbook: XLSX.WorkBook, fileName: string): CatalogImportItem[] {
  const allItems: CatalogImportItem[] = [];
  const defaultPubFromFile =
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/^(katalog|catalog|compile|publishing)[_\s-]*/gi, "")
      .replace(/[_\s-]+rapih.*$/i, "")
      .replace(/_/g, " ")
      .trim() || "Breakout Music";

  const sheetNames = workbook.SheetNames || [];
  const hasCompileAll = sheetNames.find((s) => s.toUpperCase().includes("COMPILE ALL"));
  const sheetsToProcess = hasCompileAll && sheetNames.length > 1 ? [hasCompileAll] : sheetNames;

  for (const sheetName of sheetsToProcess) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;
    const rows2D = XLSX.utils.sheet_to_json<any[]>(worksheet, { header: 1, defval: "" });

    if (worksheet["!ref"]) {
      const range = XLSX.utils.decode_range(worksheet["!ref"]);
      const maxR = Math.min(range.e.r, rows2D.length - 1);
      const maxC = Math.min(range.e.c, 30);
      for (let r = range.s.r; r <= maxR; r++) {
        const rowArr = rows2D[r];
        if (!Array.isArray(rowArr)) continue;
        for (let c = range.s.c; c <= maxC; c++) {
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = worksheet[addr];
          if (!cell) continue;
          let extraUrl = "";
          if (cell.l && typeof cell.l.Target === "string") {
            extraUrl = cell.l.Target;
          } else if (cell.f && typeof cell.f === "string" && /HYPERLINK/i.test(cell.f)) {
            const m = cell.f.match(/"(https?:\/\/[^"]+)"/i);
            if (m) extraUrl = m[1];
          }
          if (extraUrl && !String(rowArr[c] ?? "").includes(extraUrl)) {
            rowArr[c] = `${rowArr[c] ?? ""} ${extraUrl}`.trim();
          }
        }
      }
    }

    const fallbackPub =
      sheetName && !/^sheet\d*$/i.test(sheetName) && !sheetName.toUpperCase().includes("COMPILE ALL")
        ? sheetName.trim()
        : defaultPubFromFile;
    const items = extractItemsFromRows2D(rows2D, fallbackPub);
    allItems.push(...items);
  }

  return allItems;
}

async function extractItemsFromPdfBuffer(buffer: Buffer, fileName: string): Promise<CatalogImportItem[]> {
  let docDefaultPub = normalizePublisherName(
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/^(katalog|catalog|compile|publishing)[_\s-]*/gi, "")
      .replace(/[_\s-]+rapih.*$/i, "")
      .replace(/_/g, " ")
      .trim() || "Breakout Music"
  );

  try {
    const runtimeRequire = eval("require");
    const pdfParseModule: any = runtimeRequire("pdf-parse");
    const PDFParseClass = pdfParseModule.PDFParse || pdfParseModule.default?.PDFParse;
    if (typeof PDFParseClass === "function") {
      const parser = new PDFParseClass({ data: buffer });
      const doc = await parser.load();
      let colAnchors: { x: number; dataX: number | null; role: ColRole; idx: number }[] | null = null;
      const results: CatalogImportItem[] = [];

      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();
        const annots = await page.getAnnotations();

        const rawItems: { x: number; y: number; text: string }[] = [];
        for (const item of tc.items || []) {
          const text = String(item.str || "").replace(/\s+/g, " ").trim();
          if (!text) continue;
          const x = item.transform ? Number(item.transform[4]) : 0;
          const y = item.transform ? Number(item.transform[5]) : 0;
          rawItems.push({ x, y, text });
          if (p === 1) {
            if (/^CATALOG\s+RPH$/i.test(text)) {
              docDefaultPub = "RPH";
            }
            const pubMatch = text.match(/^PUBLISHER:\s*(.+)$/i);
            if (pubMatch && pubMatch[1].trim().length > 2) {
              docDefaultPub = normalizePublisherName(pubMatch[1].trim());
            }
          }
        }

        rawItems.sort((a, b) => b.y - a.y || a.x - b.x);
        const lines: { y: number; cells: { x: number; y: number; text: string }[]; annotUrls?: string[] }[] = [];
        for (const it of rawItems) {
          let found = lines.find((l) => Math.abs(l.y - it.y) <= 3.5);
          if (!found) {
            found = { y: it.y, cells: [] };
            lines.push(found);
          }
          found.cells.push(it);
        }
        lines.sort((a, b) => b.y - a.y);
        for (const l of lines) l.cells.sort((a, b) => a.x - b.x);

        const mergedLines: typeof lines = [];
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          if (l.cells.length === 1 && mergedLines.length > 0) {
            const txt = l.cells[0].text;
            const prev = mergedLines[mergedLines.length - 1];
            const next = i + 1 < lines.length ? lines[i + 1] : null;
            if (/^https?:\/\//i.test(txt) && next && next.cells.length >= 3 && Math.abs(l.y - next.y) <= 12) {
              next.cells.push(l.cells[0]);
              next.cells.sort((a, b) => a.x - b.x);
              continue;
            }
            if (prev.cells.length >= 3 && Math.abs(prev.y - l.y) <= 12) {
              const lastCell = prev.cells[prev.cells.length - 1];
              if (/https?:\/\//i.test(lastCell.text)) {
                lastCell.text = lastCell.text + txt;
              } else {
                prev.cells.push(l.cells[0]);
              }
              continue;
            }
          }
          mergedLines.push(l);
        }

        const linkAnnots = (annots || []).filter((a: any) => a.subtype === "Link" && (a.url || a.unsafeUrl));
        const bukaLines = mergedLines.filter((l) => l.cells.some((c) => /buka\s+link/i.test(c.text)));
        if (bukaLines.length > 0 && bukaLines.length === linkAnnots.length) {
          for (let i = 0; i < bukaLines.length; i++) {
            bukaLines[i].annotUrls = [linkAnnots[i].url || linkAnnots[i].unsafeUrl];
          }
        } else {
          for (const a of linkAnnots) {
            const url = a.url || a.unsafeUrl;
            const rect = a.rect || [0, 0, 0, 0];
            const ay = (Number(rect[1]) + Number(rect[3])) / 2;
            let bestLine: (typeof mergedLines)[0] | null = null;
            let minDiff = 999;
            for (const l of mergedLines) {
              const d = Math.abs(l.y - ay);
              if (d < minDiff) {
                minDiff = d;
                bestLine = l;
              }
            }
            if (bestLine && minDiff <= 25) {
              if (!bestLine.annotUrls) bestLine.annotUrls = [];
              bestLine.annotUrls.push(url);
            }
          }
        }

        for (const line of mergedLines) {
          const cells = line.cells;
          const joined = cells.map((c) => c.text).join(" ");
          const lower = joined.toLowerCase();
          if (
            /^halaman\s+\d+/i.test(joined) ||
            /^page\s+\d+/i.test(joined) ||
            lower.includes("katalog repertoire lagu") ||
            lower.includes("daftar katalog lagu") ||
            lower.includes("data lagu") ||
            lower.includes("dokumen resmi")
          ) {
            continue;
          }

          const roles = cells.map((c) => classifyHeader(c.text));
          if (
            roles.includes("title") &&
            (roles.includes("songId") ||
              roles.includes("artist") ||
              roles.includes("composer") ||
              roles.includes("publisher"))
          ) {
            if (cells.length >= 3) {
              colAnchors = cells.map((c, idx) => ({
                x: c.x,
                dataX: null,
                role: classifyHeader(c.text),
                idx,
              }));
            }
            continue;
          }

          if (cells.length === 2 && lower.includes("status") && lower.includes("aktif")) continue;

          if (colAnchors && cells.length >= 3) {
            let songId = "";
            let pubSongId = "";
            let title = "";
            let artist = "";
            let composer = "";
            let publisher = "";
            let status = "Aktif";
            let ytVal = "";
            let driveVal = "";

            if (cells.length === colAnchors.length) {
              for (let i = 0; i < cells.length; i++) {
                if (colAnchors[i].dataX === null) colAnchors[i].dataX = cells[i].x;
                const r = colAnchors[i].role;
                const t = cells[i].text;
                if (r === "songId") songId = t;
                else if (r === "pubSongId") pubSongId = t;
                else if (r === "title") title = t;
                else if (r === "artist") artist = t;
                else if (r === "composer") composer = t;
                else if (r === "publisher") publisher = t;
                else if (r === "status") status = t;
                else if (r === "youtube") ytVal = t;
                else if (r === "drive") driveVal = t;
              }
            } else {
              for (const cell of cells) {
                let best = colAnchors[0];
                let minDist = Math.abs(cell.x - (best.dataX ?? best.x));
                for (const anc of colAnchors) {
                  const d = Math.abs(cell.x - (anc.dataX ?? anc.x));
                  if (d < minDist) {
                    minDist = d;
                    best = anc;
                  }
                }
                const r = best.role;
                const t = cell.text;
                if (r === "songId") songId = songId ? `${songId} ${t}` : t;
                else if (r === "pubSongId") pubSongId = pubSongId ? `${pubSongId} ${t}` : t;
                else if (r === "title") title = title ? `${title} ${t}` : t;
                else if (r === "artist") artist = artist ? `${artist} ${t}` : t;
                else if (r === "composer") composer = composer ? `${composer} ${t}` : t;
                else if (r === "publisher") publisher = publisher ? `${publisher} ${t}` : t;
                else if (r === "status") status = t;
                else if (r === "youtube") ytVal = ytVal ? `${ytVal}${t}` : t;
                else if (r === "drive") driveVal = driveVal ? `${driveVal}${t}` : t;
              }
            }

            if (/^\d+[.)]?$/.test(songId)) songId = "";
            if (!songId && pubSongId && !/^\d+[.)]?$/.test(pubSongId)) songId = pubSongId;
            if (!title || title === "-" || title.toLowerCase() === "judul lagu") continue;

            const finalArtist = isNonEmptyVal(artist)
              ? artist
              : isNonEmptyVal(composer)
              ? composer
              : "-";
            const finalPub = normalizePublisherName(
              docDefaultPub === "RPH"
                ? "RPH"
                : isNonEmptyVal(publisher)
                ? publisher
                : docDefaultPub
            );

            let finalSongId = songId.replace(/\s+/g, "").trim();
            if (!finalSongId || finalSongId === "-") {
              const pubPrefix = finalPub.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4) || "CAT";
              const titlePrefix = title.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6) || "SONG";
              finalSongId = `${pubPrefix}-${titlePrefix}-${results.length + 1}`;
            }

            const { youtubeLink: rawYt, driveLink } = extractUrlsFromValues([
              ytVal,
              driveVal,
              ...(line.annotUrls || []),
              ...cells.map((c) => c.text),
            ]);
            const youtubeLink = resolveYoutubeLink(rawYt, finalSongId, title, finalArtist);

            results.push({
              songId: finalSongId,
              title,
              artist: finalArtist,
              publisher: finalPub,
              status: status && status.toLowerCase().includes("review") ? "Review" : "Aktif",
              youtubeLink,
              driveLink,
            });
          }
        }
      }

      await parser.destroy();
      if (results.length > 0) return results;
    }
  } catch (err) {
    console.warn("PDFParse extraction warning:", err);
  }

  return [];
}

async function withDbRetry<T>(fn: () => Promise<T>, retries = 4): Promise<T> {
  let lastErr: any;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      const delay = 800 * (attempt + 1);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

export async function POST(req: Request) {
  try {
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json({ error: "File tidak ditemukan" }, { status: 400 });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    const fileName = file.name || "catalog";
    const lowerName = fileName.toLowerCase();

    let rawItems: CatalogImportItem[] = [];

    if (lowerName.endsWith(".xlsx") || lowerName.endsWith(".xls") || lowerName.endsWith(".csv")) {
      const workbook = XLSX.read(buffer, { type: "buffer" });
      rawItems = extractItemsFromExcelWorkbook(workbook, fileName);
    } else if (lowerName.endsWith(".pdf")) {
      rawItems = await extractItemsFromPdfBuffer(buffer, fileName);
    } else {
      return NextResponse.json(
        { error: "Format file tidak didukung. Gunakan .xlsx, .xls, .csv, atau .pdf" },
        { status: 400 }
      );
    }

    const dedupMap = new Map<string, CatalogImportItem>();
    for (const item of rawItems) {
      if (!item.title || !item.songId) continue;
      const existing = dedupMap.get(item.songId);
      if (!existing) {
        dedupMap.set(item.songId, item);
      } else {
        dedupMap.set(item.songId, {
          ...item,
          youtubeLink: item.youtubeLink || existing.youtubeLink,
          driveLink: item.driveLink || existing.driveLink,
        });
      }
    }

    const itemsToInsert = Array.from(dedupMap.values());

    if (itemsToInsert.length === 0) {
      return NextResponse.json(
        {
          error:
            "Tidak ada baris lagu valid yang terdeteksi dari file. Pastikan file memiliki kolom Judul Lagu (Title) dan Vokal/Artis/Publisher.",
        },
        { status: 400 }
      );
    }

    let insertedCount = 0;
    const BATCH_SIZE = 250;

    for (let i = 0; i < itemsToInsert.length; i += BATCH_SIZE) {
      const batch = itemsToInsert.slice(i, i + BATCH_SIZE);
      const valuesSql: string[] = [];
      const params: any[] = [];

      batch.forEach((item, idx) => {
        const base = idx * 7;
        valuesSql.push(
          `(gen_random_uuid()::text, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
        );
        params.push(
          item.songId,
          item.title,
          item.artist,
          item.publisher,
          item.status || "Aktif",
          item.youtubeLink,
          item.driveLink
        );
      });

      const sql = `
        INSERT INTO "Catalog" ("id", "songId", "title", "artist", "publisher", "status", "youtubeLink", "driveLink", "createdAt", "updatedAt")
        VALUES ${valuesSql.join(", ")}
        ON CONFLICT ("songId") DO UPDATE SET
          "title" = EXCLUDED."title",
          "artist" = EXCLUDED."artist",
          "publisher" = EXCLUDED."publisher",
          "status" = EXCLUDED."status",
          "youtubeLink" = COALESCE(EXCLUDED."youtubeLink", "Catalog"."youtubeLink"),
          "driveLink" = COALESCE(EXCLUDED."driveLink", "Catalog"."driveLink"),
          "updatedAt" = CURRENT_TIMESTAMP
      `;

      await withDbRetry(() => prisma.$executeRawUnsafe(sql, ...params));
      insertedCount += batch.length;
    }

    return NextResponse.json({
      success: true,
      count: insertedCount,
      message: `Berhasil mengimpor ${insertedCount} lagu ke Katalog Musik.`,
    });
  } catch (err: any) {
    console.error("Catalog Import Error:", err);
    return NextResponse.json(
      { error: "Gagal memproses file katalog: " + (err?.message || "Internal Server Error") },
      { status: 500 }
    );
  }
}
