import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getRequestIp } from "@/lib/server/rateLimit";
import { verifyViewerToken } from "@/lib/server/roomToken";
import { generateTurnCredentials } from "@/lib/server/turnCredentials";

type TurnCredentialsRequest = {
  roomId?: string;
  token?: string;
};

export async function POST(request: NextRequest) {
  const ip = getRequestIp(request.headers);
  const rate = await checkRateLimit({
    key: `turn:credentials:${ip}`,
    limit: 120,
    windowSeconds: 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many TURN credential requests. Slow down." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const body = (await request.json()) as TurnCredentialsRequest;
  const roomId = body.roomId?.trim().toUpperCase();
  const token = body.token?.trim();

  if (!roomId || !token) {
    return NextResponse.json(
      { error: "roomId and token are required" },
      { status: 400 },
    );
  }

  const verified = verifyViewerToken(token);
  if ("error" in verified) {
    return NextResponse.json({ error: verified.error }, { status: 401 });
  }
  if (verified.roomId.toUpperCase() !== roomId) {
    return NextResponse.json({ error: "Token does not match room" }, { status: 401 });
  }

  const credentials = generateTurnCredentials(roomId);
  return NextResponse.json(credentials);
}
