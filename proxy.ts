import { NextRequest, NextResponse } from "next/server";

const securityHeaders: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy":
    "camera=(self), microphone=(self), geolocation=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-site",
};

function parseAllowedOrigins() {
  return (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function getRequestOrigin(request: NextRequest) {
  const proto = request.headers.get("x-forwarded-proto") ?? "http";
  const host = request.headers.get("host");
  if (!host) {
    return null;
  }
  return `${proto}://${host}`;
}

function isOriginAllowed(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin) {
    return { allowed: true, origin: null };
  }

  const requestOrigin = getRequestOrigin(request);
  if (requestOrigin && origin === requestOrigin) {
    return { allowed: true, origin };
  }

  const allowedOrigins = parseAllowedOrigins();
  if (allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
    return { allowed: true, origin };
  }

  return { allowed: false, origin };
}

function applySecurityHeaders(response: NextResponse) {
  for (const [key, value] of Object.entries(securityHeaders)) {
    response.headers.set(key, value);
  }
}

function applyCorsHeaders(response: NextResponse, origin: string | null) {
  if (!origin) {
    return;
  }
  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  response.headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization",
  );
  response.headers.set("Access-Control-Max-Age", "600");
  response.headers.set("Vary", "Origin");
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api")) {
    const { allowed, origin } = isOriginAllowed(request);
    if (!allowed) {
      const denied = NextResponse.json(
        { error: "Origin not allowed by CORS policy" },
        { status: 403 },
      );
      applySecurityHeaders(denied);
      return denied;
    }

    if (request.method === "OPTIONS") {
      const preflight = new NextResponse(null, { status: 204 });
      applyCorsHeaders(preflight, origin);
      applySecurityHeaders(preflight);
      return preflight;
    }

    const response = NextResponse.next();
    applyCorsHeaders(response, origin);
    applySecurityHeaders(response);
    return response;
  }

  const response = NextResponse.next();
  applySecurityHeaders(response);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
