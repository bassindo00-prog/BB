import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";
import { r2Client, BUCKET_ASSETS, BUCKET_PROFILES, BUCKET_RELEASES } from "@/lib/r2";
import { getR2PublicUrl } from "@/lib/r2-helpers";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const ALLOWED_IMAGE_EXTENSIONS = [
  ".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".gif", ".jfif", ".bmp", ".svg",
];
const ALLOWED_AUDIO_EXTENSIONS = [
  ".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".wma", ".aiff", ".alac",
];

const MAX_IMAGE_SIZE = 15 * 1024 * 1024; // 15MB
const MAX_AUDIO_SIZE = 150 * 1024 * 1024; // 150MB

async function ensureTempChunkTable() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS temp_upload_chunks (
      id TEXT PRIMARY KEY,
      upload_id TEXT NOT NULL,
      chunk_index INT NOT NULL,
      data TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

function resolveBucketAndKey(
  fileType: string,
  filename: string,
  userId: string,
  artistId?: string
): { bucket: string; key: string } {
  const timestamp = Date.now();
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const ext = safeName.includes(".")
    ? safeName.substring(safeName.lastIndexOf(".")).toLowerCase()
    : fileType === "audio"
      ? ".mp3"
      : ".jpg";

  if (fileType === "audio") {
    return {
      bucket: BUCKET_RELEASES,
      key: `audio/${artistId || userId}-${timestamp}${ext}`,
    };
  }
  if (fileType === "cover") {
    return {
      bucket: BUCKET_RELEASES,
      key: `covers/${artistId || userId}-${timestamp}${ext}`,
    };
  }
  if (fileType === "profile" || fileType === "avatar") {
    return {
      bucket: BUCKET_PROFILES,
      key: `avatars/${userId}-${timestamp}${ext}`,
    };
  }
  return {
    bucket: BUCKET_ASSETS,
    key: `cms/${userId}-${timestamp}${ext}`,
  };
}

export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
    const userId = session.user.id;
    const contentTypeHeader = req.headers.get("content-type") || "";

    // Binary chunk upload via multipart/form-data
    if (contentTypeHeader.includes("multipart/form-data")) {
      const formData = await req.formData();
      const uploadId = String(formData.get("uploadId") || "");
      const key = String(formData.get("key") || "");
      const bucket = String(formData.get("bucket") || BUCKET_RELEASES);
      const partNumber = parseInt(String(formData.get("partNumber") || "1"), 10);
      const flush = String(formData.get("flush") || "true") === "true";
      const subIndex = parseInt(String(formData.get("subIndex") || "0"), 10);
      const chunkFile = formData.get("chunk") as File | null;

      if (!uploadId || !key || !chunkFile || isNaN(partNumber) || partNumber < 1) {
        return NextResponse.json(
          { ok: false, error: "Parameter chunk upload tidak lengkap" },
          { status: 400 }
        );
      }

      const currentBuffer = Buffer.from(await chunkFile.arrayBuffer());
      const chunkRowId = `${uploadId}:p${partNumber}:s0`;

      if (!flush) {
        // Store first half (3 MiB) temporarily in Postgres until second half arrives
        const base64Data = currentBuffer.toString("base64");
        try {
          await prisma.$executeRawUnsafe(
            `INSERT INTO temp_upload_chunks (id, upload_id, chunk_index, data)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO UPDATE SET data = $4`,
            chunkRowId,
            uploadId,
            partNumber,
            base64Data
          );
        } catch {
          await ensureTempChunkTable();
          await prisma.$executeRawUnsafe(
            `INSERT INTO temp_upload_chunks (id, upload_id, chunk_index, data)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO UPDATE SET data = $4`,
            chunkRowId,
            uploadId,
            partNumber,
            base64Data
          );
        }

        return NextResponse.json({
          ok: true,
          buffered: true,
          partNumber,
          subIndex,
        });
      }

      // Flush = true: combine with buffered sub0 (if subIndex > 0) and send R2 UploadPart
      let partBody: Buffer = currentBuffer;
      if (subIndex > 0) {
        const rows = (await prisma.$queryRawUnsafe(
          `SELECT data FROM temp_upload_chunks WHERE id = $1 LIMIT 1`,
          chunkRowId
        )) as Array<{ data: string }>;

        if (!rows || rows.length === 0) {
          return NextResponse.json(
            { ok: false, error: `Chunk sebelumnya untuk part ${partNumber} tidak ditemukan` },
            { status: 400 }
          );
        }

        const firstBuffer = Buffer.from(rows[0].data, "base64");
        partBody = Buffer.concat([firstBuffer, currentBuffer]);
      }

      const uploadPartRes = await r2Client.send(
        new UploadPartCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: partBody,
        })
      );

      if (subIndex > 0) {
        prisma
          .$executeRawUnsafe(`DELETE FROM temp_upload_chunks WHERE id = $1`, chunkRowId)
          .catch(() => {});
      }

      return NextResponse.json({
        ok: true,
        partNumber,
        etag: uploadPartRes.ETag,
      });
    }

    // JSON control actions: init, complete, abort
    const body = await req.json();
    const action = body?.action;

    if (action === "init") {
      const filename = String(body.filename || "file.mp3");
      const fileType = String(body.fileType || "audio").toLowerCase();
      const fileSize = Number(body.fileSize || 0);
      const contentType =
        String(body.contentType || "") ||
        (fileType === "audio" ? "audio/mpeg" : "image/jpeg");
      const artistId = body.artistId ? String(body.artistId) : undefined;

      const ext = filename.includes(".")
        ? filename.substring(filename.lastIndexOf(".")).toLowerCase()
        : "";

      if (fileType === "audio") {
        if (ext && !ALLOWED_AUDIO_EXTENSIONS.includes(ext)) {
          return NextResponse.json(
            { ok: false, error: `Format audio ${ext} tidak didukung.` },
            { status: 400 }
          );
        }
        if (fileSize > MAX_AUDIO_SIZE) {
          return NextResponse.json(
            { ok: false, error: "Ukuran file audio melebihi batas maksimum 150 MB." },
            { status: 400 }
          );
        }
      } else if (fileType === "cover") {
        if (ext && !ALLOWED_IMAGE_EXTENSIONS.includes(ext)) {
          return NextResponse.json(
            { ok: false, error: `Format gambar ${ext} tidak didukung.` },
            { status: 400 }
          );
        }
        if (fileSize > MAX_IMAGE_SIZE) {
          return NextResponse.json(
            { ok: false, error: "Ukuran file cover melebihi batas maksimum 15 MB." },
            { status: 400 }
          );
        }
      }

      const { bucket, key } = resolveBucketAndKey(fileType, filename, userId, artistId);

      const initRes = await r2Client.send(
        new CreateMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          ContentType: contentType,
        })
      );

      if (!initRes.UploadId) {
        return NextResponse.json(
          { ok: false, error: "Gagal memulai multipart upload ke R2" },
          { status: 500 }
        );
      }

      const publicUrl = await getR2PublicUrl(bucket, key);

      return NextResponse.json({
        ok: true,
        uploadId: initRes.UploadId,
        key,
        bucket,
        publicUrl,
      });
    }

    if (action === "complete") {
      const uploadId = String(body.uploadId || "");
      const key = String(body.key || "");
      const bucket = String(body.bucket || BUCKET_RELEASES);
      const parts = Array.isArray(body.parts) ? body.parts : [];

      if (!uploadId || !key || parts.length === 0) {
        return NextResponse.json(
          { ok: false, error: "Data penyelesaian upload tidak lengkap" },
          { status: 400 }
        );
      }

      const sortedParts = [...parts]
        .map((p: any) => ({
          PartNumber: Number(p.PartNumber ?? p.partNumber),
          ETag: String(p.ETag ?? p.etag),
        }))
        .sort((a, b) => a.PartNumber - b.PartNumber);

      await r2Client.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: sortedParts,
          },
        })
      );

      // Clean up any leftover temp chunks for this uploadId
      prisma
        .$executeRawUnsafe(`DELETE FROM temp_upload_chunks WHERE upload_id = $1`, uploadId)
        .catch(() => {});

      const publicUrl = await getR2PublicUrl(bucket, key);

      return NextResponse.json({
        ok: true,
        success: true,
        key,
        url: publicUrl,
        bucket,
      });
    }

    if (action === "abort") {
      const uploadId = String(body.uploadId || "");
      const key = String(body.key || "");
      const bucket = String(body.bucket || BUCKET_RELEASES);

      if (uploadId && key) {
        await r2Client
          .send(
            new AbortMultipartUploadCommand({
              Bucket: bucket,
              Key: key,
              UploadId: uploadId,
            })
          )
          .catch(() => {});
        prisma
          .$executeRawUnsafe(`DELETE FROM temp_upload_chunks WHERE upload_id = $1`, uploadId)
          .catch(() => {});
      }

      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ ok: false, error: "Action tidak dikenal" }, { status: 400 });
  } catch (error: any) {
    console.error("Chunk upload API error:", error);
    return NextResponse.json(
      { ok: false, error: error?.message || "Gagal mengunggah chunk file" },
      { status: 500 }
    );
  }
}
