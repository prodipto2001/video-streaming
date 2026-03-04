import { NextResponse } from "next/server";
import { createRoom } from "@/lib/server/roomStore";
import { createViewerToken } from "@/lib/server/roomToken";
import { checkRateLimit, getRequestIp } from "@/lib/server/rateLimit";

export async function POST(request: Request) {
  const ip = getRequestIp(request.headers);
  const rate = await checkRateLimit({
    key: `rooms:create:${ip}`,
    limit: 20,
    windowSeconds: 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many create room requests. Try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const room = await createRoom();
  const viewerToken = createViewerToken(room.roomId);
  return NextResponse.json({ ...room, viewerToken });
}
