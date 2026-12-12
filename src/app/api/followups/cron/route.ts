import { NextResponse } from "next/server";
import { processDueFollowups } from "@/lib/followups/server";

export const dynamic = "force-dynamic";

function isAuthorized(request: Request): boolean {
  const secret = process.env.AUTOMATION_CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return token === secret;
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await processDueFollowups(50);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[followups/cron] failed", err);
    return NextResponse.json({ error: "Cron failed" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return GET(request);
}
