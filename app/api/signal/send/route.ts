import { NextRequest, NextResponse } from "next/server";
import { sendSignal, type SignalType } from "@/lib/server/roomStore";
import { checkRateLimit, getRequestIp } from "@/lib/server/rateLimit";

type SendSignalRequest = {
  roomId?: string;
  from?: string;
  to?: string;
  type?: SignalType;
  payload?: unknown;
};

export async function POST(request: NextRequest) {
  const ip = getRequestIp(request.headers);
  const rate = await checkRateLimit({
    key: `signal:send:${ip}`,
    limit: 600,
    windowSeconds: 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many signaling send requests. Slow down." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const body = (await request.json()) as SendSignalRequest;
  const roomId = body.roomId?.trim().toUpperCase();

  if (!roomId || !body.from || !body.to || !body.type) {
    return NextResponse.json(
      { error: "roomId, from, to and type are required" },
      { status: 400 },
    );
  }

  const result = await sendSignal(roomId, body.from, body.to, body.type, body.payload);
  if ("error" in result) {
    return NextResponse.json(result, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
