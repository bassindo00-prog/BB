import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { sendWithdrawalPaidEmail, sendWithdrawalRejectedEmail } from "@/lib/email";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id;

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const amount = Number(body.amount);

    if (isNaN(amount) || amount <= 0) {
      return NextResponse.json(
        { error: "Jumlah penarikan harus lebih dari Rp 0" },
        { status: 400 }
      );
    }

    const newId = `cmw${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const todayStr = new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "-");
    const methodStr = body.method || "Bank BCA";
    const holderStr = body.accountHolder || session?.user?.name || "Musisi";
    const accNumberStr = body.accountNumber || "-";

    await prisma.$executeRawUnsafe(
      `INSERT INTO "Withdrawal" ("id", "userId", "amount", "method", "accountNumber", "accountHolder", "status", "date", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      newId,
      userId,
      amount,
      methodStr,
      accNumberStr,
      holderStr,
      "Pending",
      todayStr
    ).catch((err) => console.warn("Failed to insert into Withdrawal table:", err));

    let withdrawal: any = { id: newId, amount, status: "PENDING" };
    try {
      withdrawal = await prisma.withdrawRequest.create({
        data: {
          userId,
          amount,
          bankName: methodStr,
          accountNumber: accNumberStr,
          accountName: holderStr,
          status: "PENDING",
        },
      });
    } catch {}

    return NextResponse.json({ ok: true, withdrawal });
  } catch (error) {
    console.error("POST withdrawal error:", error);
    return NextResponse.json(
      { error: "Failed to create withdrawal request" },
      { status: 500 }
    );
  }
}

async function processWithdrawalApproval(withdrawRequests: Array<{ id: string; userId: string; amount: number }>) {
  for (const wr of withdrawRequests) {
    try {
      if (!wr.userId || !wr.amount || wr.amount <= 0) continue;
      // Kurangi royaltyBalance user sebesar amount yang ditarik (tidak boleh minus dari 0)
      await prisma.$executeRawUnsafe(
        `UPDATE "User"
         SET "royaltyBalance" = GREATEST(0, COALESCE("royaltyBalance", 0) - $1),
             "updatedAt" = NOW()
         WHERE "id" = $2`,
        Number(wr.amount),
        wr.userId
      ).catch(() => {});

      await prisma.$executeRawUnsafe(
        `UPDATE "users"
         SET "royaltyBalance" = GREATEST(0, COALESCE("royaltyBalance", 0) - $1)
         WHERE "id" = $2`,
        Number(wr.amount),
        wr.userId
      ).catch(() => {});
    } catch (err) {
      console.error("Error deducting balance for withdrawal:", wr.id, err);
    }
  }
}

async function notifyWithdrawalUsers(withdrawalIds: string[], targetStatus: "APPROVED" | "REJECTED") {
  for (const wId of withdrawalIds) {
    try {
      let userEmail = "";
      let userName = "Musisi";
      let userId = "";

      const wr = await prisma.withdrawRequest.findUnique({
        where: { id: wId },
        include: { user: true },
      }).catch(() => null);

      if (wr?.user) {
        userEmail = wr.user.email || "";
        userName = wr.user.name || wr.accountName || "Musisi";
        userId = wr.userId;
      } else {
        const rows = (await prisma.$queryRawUnsafe(
          `SELECT w."userId", w."accountHolder", u.email, u.name
           FROM "Withdrawal" w
           LEFT JOIN "User" u ON u.id = w."userId"
           WHERE w.id = $1 LIMIT 1`,
          wId
        ).catch(() => [])) as any[];

        if (rows && rows[0]) {
          userEmail = rows[0].email || "";
          userName = rows[0].name || rows[0].accountHolder || "Musisi";
          userId = rows[0].userId || "";
        }
      }

      if (userEmail) {
        if (targetStatus === "APPROVED") {
          await sendWithdrawalPaidEmail(userEmail, userName);
        } else {
          await sendWithdrawalRejectedEmail(userEmail, userName);
        }
      }
    } catch (e) {
      console.error("Failed to send withdrawal email for", wId, e);
    }
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await req.json();
    const { id, ids, allPending, status } = body;

    const targetStatus = status === "Approved" ? "APPROVED" : "REJECTED";
    const statusDb = status === "Approved" ? "Approved" : "Rejected";

    if (allPending) {
      const pendingRequests = await prisma.withdrawRequest.findMany({
        where: { status: "PENDING" },
        select: { id: true, userId: true, amount: true },
      }).catch(() => []);

      const targetIds = pendingRequests.map((r) => r.id);

      await prisma.$executeRawUnsafe(
        `UPDATE "Withdrawal" SET "status" = $1 WHERE UPPER("status") = 'PENDING'`,
        statusDb
      ).catch(() => {});

      await prisma.withdrawRequest.updateMany({
        where: { status: "PENDING" },
        data: { status: targetStatus },
      }).catch(() => {});

      if (targetStatus === "APPROVED") {
        await processWithdrawalApproval(pendingRequests);
      }

      await notifyWithdrawalUsers(targetIds, targetStatus);
      return NextResponse.json({ ok: true, count: targetIds.length });
    }

    if (Array.isArray(ids) && ids.length > 0) {
      const targetRequests = await prisma.withdrawRequest.findMany({
        where: { id: { in: ids }, status: "PENDING" },
        select: { id: true, userId: true, amount: true },
      }).catch(() => []);

      for (const singleId of ids) {
        await prisma.$executeRawUnsafe(
          `UPDATE "Withdrawal" SET "status" = $1 WHERE "id" = $2`,
          statusDb,
          singleId
        ).catch(() => {});
      }

      await prisma.withdrawRequest.updateMany({
        where: { id: { in: ids } },
        data: { status: targetStatus },
      }).catch(() => {});

      if (targetStatus === "APPROVED") {
        await processWithdrawalApproval(targetRequests);
      }

      await notifyWithdrawalUsers(ids, targetStatus);
      return NextResponse.json({ ok: true });
    }

    if (id) {
      const targetRequest = await prisma.withdrawRequest.findUnique({
        where: { id },
        select: { id: true, userId: true, amount: true, status: true },
      }).catch(() => null);

      await prisma.$executeRawUnsafe(
        `UPDATE "Withdrawal" SET "status" = $1 WHERE "id" = $2`,
        statusDb,
        id
      ).catch(() => {});

      await prisma.withdrawRequest.update({
        where: { id },
        data: { status: targetStatus },
      }).catch(() => {});

      // Jika disetujui dan sebelumnya statusnya PENDING, kurangi saldo user
      if (targetStatus === "APPROVED" && targetRequest && targetRequest.status === "PENDING") {
        await processWithdrawalApproval([targetRequest]);
      }

      await notifyWithdrawalUsers([id], targetStatus);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "No target specified" }, { status: 400 });
  } catch (error) {
    console.error("PATCH withdrawal error:", error);
    return NextResponse.json(
      { error: "Failed to update withdrawal" },
      { status: 500 }
    );
  }
}
