import { NextResponse } from "next/server";
import { getHealthReport } from "@/lib/server/health";
import { checkRateLimit, getRequestIp } from "@/lib/server/rateLimit";

export async function GET(request: Request) {
  const ip = getRequestIp(request.headers);
  const rate = await checkRateLimit({
    key: `health:${ip}`,
    limit: 30,
    windowSeconds: 60,
  });

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many health checks. Try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const health = await getHealthReport();
  return NextResponse.json(health);
}
