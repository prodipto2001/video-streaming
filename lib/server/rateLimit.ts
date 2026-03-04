import { createClient } from "redis";

type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

type LimitOptions = {
  key: string;
  limit: number;
  windowSeconds: number;
};

const memoryStore = new Map<string, { count: number; resetAt: number }>();

type AppRedisClient = ReturnType<typeof createClient>;
let redisClient: AppRedisClient | null = null;
let redisPromise: Promise<AppRedisClient | null> | null = null;
let redisUnavailableLogged = false;
let redisErrorLogged = false;

async function getRedisClient() {
  if (redisClient?.isOpen) {
    return redisClient;
  }

  if (redisPromise) {
    return redisPromise;
  }

  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    return null;
  }

  redisPromise = (async () => {
    try {
      const client = createClient({
        url: redisUrl,
        socket: {
          connectTimeout: 1500,
          reconnectStrategy: false,
        },
      });
      client.on("error", (error) => {
        if (!redisErrorLogged) {
          console.error("Rate limit Redis error:", error);
          redisErrorLogged = true;
        }
      });
      await client.connect();
      redisClient = client;
      redisUnavailableLogged = false;
      redisErrorLogged = false;
      return client;
    } catch (error) {
      if (!redisUnavailableLogged) {
        console.error("Rate limit Redis unavailable, using memory fallback.", error);
        redisUnavailableLogged = true;
      }
      return null;
    } finally {
      redisPromise = null;
    }
  })();

  return redisPromise;
}

function checkMemoryLimit(options: LimitOptions): RateLimitResult {
  const now = Date.now();
  const bucket = memoryStore.get(options.key);
  const resetAt = now + options.windowSeconds * 1000;

  if (!bucket || now > bucket.resetAt) {
    memoryStore.set(options.key, { count: 1, resetAt });
    return {
      allowed: true,
      remaining: Math.max(options.limit - 1, 0),
      retryAfterSeconds: options.windowSeconds,
    };
  }

  bucket.count += 1;
  memoryStore.set(options.key, bucket);

  const remaining = Math.max(options.limit - bucket.count, 0);
  const retryAfterSeconds = Math.max(
    Math.ceil((bucket.resetAt - now) / 1000),
    1,
  );

  return {
    allowed: bucket.count <= options.limit,
    remaining,
    retryAfterSeconds,
  };
}

export async function checkRateLimit(options: LimitOptions): Promise<RateLimitResult> {
  const redis = await getRedisClient();
  if (!redis) {
    return checkMemoryLimit(options);
  }

  const rateKey = `ratelimit:${options.key}`;
  const count = await redis.incr(rateKey);
  if (count === 1) {
    await redis.expire(rateKey, options.windowSeconds);
  }
  const ttl = await redis.ttl(rateKey);

  return {
    allowed: count <= options.limit,
    remaining: Math.max(options.limit - count, 0),
    retryAfterSeconds: ttl > 0 ? ttl : options.windowSeconds,
  };
}

export function getRequestIp(headers: Headers) {
  const trustProxy = (process.env.TRUST_PROXY ?? "false").toLowerCase() === "true";

  if (trustProxy) {
    const forwardedFor = headers.get("x-forwarded-for");
    if (forwardedFor) {
      const [first] = forwardedFor.split(",");
      return first.trim();
    }

    const realIp = headers.get("x-real-ip");
    if (realIp) {
      return realIp.trim();
    }

    const cfIp = headers.get("cf-connecting-ip");
    if (cfIp) {
      return cfIp.trim();
    }
  }

  const directIp = headers.get("x-real-ip");
  if (directIp) {
    return directIp.trim();
  }

  return "unknown";
}
