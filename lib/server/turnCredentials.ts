import { createHmac } from "crypto";

function parseCsv(value: string | undefined) {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function clampTtl(value: number) {
  if (Number.isNaN(value) || value <= 0) {
    return 600;
  }
  return Math.min(Math.max(value, 60), 24 * 60 * 60);
}

export function generateTurnCredentials(roomId: string) {
  const urls = parseCsv(process.env.TURN_URLS);
  const sharedSecret = process.env.TURN_SHARED_SECRET;
  const ttlSeconds = clampTtl(Number(process.env.TURN_TTL_SECONDS ?? "600"));

  if (urls.length === 0 || !sharedSecret) {
    return {
      iceServers: [] as RTCIceServer[],
      expiresAt: Date.now(),
    };
  }

  const expiresAtUnix = Math.floor(Date.now() / 1000) + ttlSeconds;
  const username = `${expiresAtUnix}:${roomId}`;
  const credential = createHmac("sha1", sharedSecret)
    .update(username)
    .digest("base64");

  return {
    iceServers: [
      {
        urls,
        username,
        credential,
      },
    ] as RTCIceServer[],
    expiresAt: expiresAtUnix * 1000,
  };
}
