import { createHmac, timingSafeEqual } from "crypto";

type ViewerTokenPayload = {
  roomId: string;
  exp: number;
};

function base64UrlEncode(value: string) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function base64UrlDecode(value: string) {
  return Buffer.from(value, "base64url").toString("utf8");
}

function getTokenSecret() {
  const secret = process.env.ROOM_TOKEN_SECRET;
  if (!secret) {
    return "dev-room-token-secret-change-me";
  }
  return secret;
}

function signRaw(value: string) {
  return createHmac("sha256", getTokenSecret()).update(value).digest("base64url");
}

export function createViewerToken(roomId: string, ttlSeconds = 60 * 60 * 2) {
  const payload: ViewerTokenPayload = {
    roomId,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };

  const payloadEncoded = base64UrlEncode(JSON.stringify(payload));
  const signature = signRaw(payloadEncoded);
  return `${payloadEncoded}.${signature}`;
}

export function verifyViewerToken(token: string) {
  const [payloadEncoded, signature] = token.split(".");
  if (!payloadEncoded || !signature) {
    return { error: "Invalid token format" as const };
  }

  const expectedSignature = signRaw(payloadEncoded);
  const provided = Buffer.from(signature, "utf8");
  const expected = Buffer.from(expectedSignature, "utf8");
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { error: "Invalid token signature" as const };
  }

  try {
    const payload = JSON.parse(base64UrlDecode(payloadEncoded)) as ViewerTokenPayload;
    const now = Math.floor(Date.now() / 1000);
    if (!payload.roomId || payload.exp < now) {
      return { error: "Token expired or invalid" as const };
    }
    return { roomId: payload.roomId };
  } catch {
    return { error: "Invalid token payload" as const };
  }
}
