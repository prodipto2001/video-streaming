import { Pool } from "pg";
import { createClient } from "redis";

type ServiceStatus = "ok" | "warn" | "error";

export type HealthReport = {
  timestamp: string;
  overall: ServiceStatus;
  services: {
    redis: { status: ServiceStatus; message: string };
    postgres: { status: ServiceStatus; message: string };
    turn: { status: ServiceStatus; message: string };
    roomToken: { status: ServiceStatus; message: string };
  };
};

function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  return Promise.race<T>([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error("timeout")), timeoutMs);
    }),
  ]);
}

async function checkRedis() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    return { status: "warn" as const, message: "REDIS_URL not configured" };
  }

  const client = createClient({ url: redisUrl });
  try {
    await withTimeout(client.connect(), 2000);
    await withTimeout(client.ping(), 2000);
    return { status: "ok" as const, message: "Redis reachable" };
  } catch (error) {
    return {
      status: "error" as const,
      message: `Redis check failed: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  } finally {
    if (client.isOpen) {
      await client.disconnect().catch(() => undefined);
    }
  }
}

async function checkPostgres() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    return { status: "warn" as const, message: "DATABASE_URL not configured" };
  }

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    await withTimeout(pool.query("SELECT 1"), 2500);
    return { status: "ok" as const, message: "Postgres reachable" };
  } catch (error) {
    return {
      status: "error" as const,
      message: `Postgres check failed: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  } finally {
    await pool.end().catch(() => undefined);
  }
}

function checkTurn() {
  const turnUrls = (process.env.TURN_URLS ?? "").trim();
  const turnSecret = (process.env.TURN_SHARED_SECRET ?? "").trim();

  if (!turnUrls || !turnSecret) {
    return {
      status: "warn" as const,
      message: "TURN_URLS or TURN_SHARED_SECRET missing",
    };
  }

  return { status: "ok" as const, message: "TURN shared-secret config present" };
}

function checkRoomToken() {
  const roomTokenSecret = (process.env.ROOM_TOKEN_SECRET ?? "").trim();
  if (!roomTokenSecret) {
    return { status: "warn" as const, message: "ROOM_TOKEN_SECRET not configured" };
  }
  return { status: "ok" as const, message: "Room token secret configured" };
}

export async function getHealthReport(): Promise<HealthReport> {
  const [redis, postgres] = await Promise.all([checkRedis(), checkPostgres()]);
  const turn = checkTurn();
  const roomToken = checkRoomToken();

  const hasError =
    redis.status === "error" ||
    postgres.status === "error";

  const hasWarn =
    redis.status === "warn" ||
    postgres.status === "warn" ||
    turn.status === "warn" ||
    roomToken.status === "warn";

  return {
    timestamp: new Date().toISOString(),
    overall: hasError ? "error" : hasWarn ? "warn" : "ok",
    services: { redis, postgres, turn, roomToken },
  };
}
