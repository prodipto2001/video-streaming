import { NextRequest, NextResponse } from "next/server";
import { pollSignals } from "@/lib/server/roomStore";
import { checkRateLimit, getRequestIp } from "@/lib/server/rateLimit";

export async function GET(request: NextRequest) {
  const ip = getRequestIp(request.headers);
  const rate = await checkRateLimit({
    key: `signal:poll:${ip}`,
    limit: 900,
    windowSeconds: 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many polling requests. Slow down." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const roomId = request.nextUrl.searchParams.get("roomId")?.trim().toUpperCase();
  const peerId = request.nextUrl.searchParams.get("peerId")?.trim();

  if (!roomId || !peerId) {
    return NextResponse.json(
      { error: "roomId and peerId are required" },
      { status: 400 },
    );
  }

  const result = await pollSignals(roomId, peerId);
  if ("error" in result) {
    return NextResponse.json(result, { status: 404 });
  }

  return NextResponse.json({ messages: result.messages });
}
