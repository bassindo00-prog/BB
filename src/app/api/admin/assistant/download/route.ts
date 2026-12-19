import { NextResponse } from "next/server";
import { auth } from "@/auth";
import fs from "fs";
import path from "path";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const session = await auth();
    const role = (session?.user as any)?.role;
    const email = session?.user?.email;

    if (role !== "ADMIN" && email !== "admin@breakoutmusic.online" && email !== "avelinfx@gmail.com") {
      return new NextResponse("Unauthorized: Hanya Admin yang berhak mengunduh file", { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const fileName = searchParams.get("file");

    if (!fileName) {
      return new NextResponse("Parameter file wajib disertakan", { status: 400 });
    }

    // Keamanan path traversal
    const safeBaseName = path.basename(fileName);
    const filePath = path.join(process.cwd(), "public", "downloads", safeBaseName);

    if (!fs.existsSync(filePath)) {
      return new NextResponse("File tidak ditemukan atau telah kedaluwarsa", { status: 404 });
    }

    const fileBuffer = fs.readFileSync(filePath);
    const ext = path.extname(safeBaseName).toLowerCase();

    let contentType = "application/octet-stream";
    if (ext === ".xlsx") contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    else if (ext === ".csv") contentType = "text/csv; charset=utf-8";
    else if (ext === ".pdf") contentType = "application/pdf";
    else if (ext === ".json") contentType = "application/json";

    return new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${safeBaseName}"`,
        "Content-Length": fileBuffer.length.toString(),
        "Cache-Control": "no-cache",
      },
    });
  } catch (error: any) {
    console.error("GET /api/admin/assistant/download error:", error);
    return new NextResponse("Internal Server Error", { status: 500 });
  }
}
