import { NextRequest, NextResponse } from "next/server";
import { joinRoom } from "@/lib/server/roomStore";
import { verifyViewerToken } from "@/lib/server/roomToken";
import { checkRateLimit, getRequestIp } from "@/lib/server/rateLimit";

type JoinRequest = {
  roomId?: string;
  token?: string;
};

export async function POST(request: NextRequest) {
  const ip = getRequestIp(request.headers);
  const rate = await checkRateLimit({
    key: `rooms:join:${ip}`,
    limit: 60,
    windowSeconds: 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many join attempts. Try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const body = (await request.json()) as JoinRequest;
  let roomId = body.roomId?.trim().toUpperCase();
  const token = body.token?.trim();

  if (token) {
    const verified = verifyViewerToken(token);
    if ("error" in verified) {
      return NextResponse.json({ error: verified.error }, { status: 401 });
    }
    roomId = verified.roomId.toUpperCase();
  }

  if (!roomId) {
    return NextResponse.json(
      { error: "roomId or token is required" },
      { status: 400 },
    );
  }

  const result = await joinRoom(roomId, "viewer");
  if ("error" in result) {
    return NextResponse.json(result, { status: 404 });
  }

  return NextResponse.json({
    roomId,
    peerId: result.peerId,
    hostId: result.hostId,
  });
}
