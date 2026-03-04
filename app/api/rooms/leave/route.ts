import { NextRequest, NextResponse } from "next/server";
import { leaveRoom } from "@/lib/server/roomStore";
import { checkRateLimit, getRequestIp } from "@/lib/server/rateLimit";

type LeaveRequest = {
  roomId?: string;
  peerId?: string;
};

export async function POST(request: NextRequest) {
  const ip = getRequestIp(request.headers);
  const rate = await checkRateLimit({
    key: `rooms:leave:${ip}`,
    limit: 120,
    windowSeconds: 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many leave requests. Try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const body = (await request.json()) as LeaveRequest;
  const roomId = body.roomId?.trim().toUpperCase();
  const peerId = body.peerId?.trim();

  if (!roomId || !peerId) {
    return NextResponse.json(
      { error: "roomId and peerId are required" },
      { status: 400 },
    );
  }

  await leaveRoom(roomId, peerId);
  return NextResponse.json({ ok: true });
}
