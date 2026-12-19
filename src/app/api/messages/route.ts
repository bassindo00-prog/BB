import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { auth } from "@/auth";
import { sendNewMessageNotification, sendNewMessageNotificationBatch } from "@/lib/email";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id;
    const { searchParams } = new URL(req.url);
    const isAdminQuery = searchParams.get("admin") === "true";
    const isAdmin = (session?.user as any)?.role === "ADMIN" || session?.user?.email === "admin@breakoutmusic.online" || session?.user?.email === "avelinfx@gmail.com";

    if (isAdminQuery && isAdmin) {
      const messages = await prisma.message.findMany({
        orderBy: { createdAt: "desc" },
        take: 50,
        include: {
          recipients: {
            include: {
              user: {
                select: { id: true, name: true, email: true },
              },
            },
          },
        },
      });

      return NextResponse.json({
        messages: messages.map((m) => {
          const singleRecipient = m.recipients.length === 1 ? m.recipients[0]?.user : null;
          return {
            id: m.id,
            title: m.subject || "Pemberitahuan",
            content: m.body || "",
            sender: "Admin BREAKOUT Distribution",
            createdAt: m.createdAt,
            user: singleRecipient
              ? { name: singleRecipient.name || "Musisi", email: singleRecipient.email }
              : null,
          };
        }),
      });
    }

    if (!userId) {
      return NextResponse.json({ messages: [] });
    }

    // Untuk User: HANYA tampilkan pesan yang ditujukan ke userId yang sedang login
    const messages = await prisma.message.findMany({
      where: {
        recipients: {
          some: { userId },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    });

    return NextResponse.json({
      messages: messages.map((m) => ({
        id: m.id,
        title: m.subject || "Pemberitahuan",
        content: m.body || "",
        sender: "Admin BREAKOUT Distribution",
        createdAt: m.createdAt,
      })),
    });
  } catch (error) {
    console.error("GET /api/messages error:", error);
    return NextResponse.json({ messages: [] });
  }
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    const senderId = session?.user?.id;
    if (!senderId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const title = (body.title || body.subject || "").trim();
    const content = (body.content || body.body || "").trim();
    const targetUserId = body.userId;

    if (!title || !content) {
      return NextResponse.json({ error: "Judul dan isi pesan wajib diisi" }, { status: 400 });
    }

    let recipientUsers: { id: string; email: string; name: string | null }[] = [];

    if (!targetUserId || targetUserId === "ALL") {
      recipientUsers = await prisma.user.findMany({
        where: { role: "USER" },
        select: { id: true, email: true, name: true },
      });
    } else {
      const singleUser = await prisma.user.findUnique({
        where: { id: targetUserId },
        select: { id: true, email: true, name: true },
      });
      if (!singleUser) {
        return NextResponse.json({ error: "User tujuan tidak ditemukan" }, { status: 404 });
      }
      recipientUsers = [singleUser];
    }

    const message = await prisma.message.create({
      data: {
        subject: title,
        body: content,
        senderId,
        recipients: {
          create: recipientUsers.map((u) => ({
            userId: u.id,
          })),
        },
      },
    });

    // Kirim email via Resend HANYA ke penerima yang dipilih
    if (recipientUsers.length === 1) {
      const target = recipientUsers[0];
      if (target.email) {
        await sendNewMessageNotification(target.email, target.name || "Musisi", title).catch((e) =>
          console.error("Failed to send single message email:", e)
        );
      }
    } else if (recipientUsers.length > 1) {
      await sendNewMessageNotificationBatch(
        recipientUsers
          .filter((u) => !!u.email)
          .map((u) => ({ email: u.email, name: u.name || "Musisi" })),
        title
      ).catch((e) => console.error("Failed to send batch message email:", e));
    }

    return NextResponse.json({ ok: true, messageId: message.id });
  } catch (error: any) {
    console.error("POST /api/messages error:", error);
    return NextResponse.json({ error: error.message || "Failed to send message" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing message id" }, { status: 400 });
    }

    await prisma.message.delete({
      where: { id },
    });

    return NextResponse.json({ ok: true });
  } catch (error: any) {
    console.error("DELETE /api/messages error:", error);
    return NextResponse.json({ error: "Failed to delete message" }, { status: 500 });
  }
}
