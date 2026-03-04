import { Pool } from "pg";

type EventType =
  | "room_created"
  | "room_joined"
  | "signal_sent"
  | "room_left"
  | "host_left";

type EventPayload = {
  type: EventType;
  roomId: string;
  peerId?: string;
  targetPeerId?: string;
  payload?: unknown;
};

let pool: Pool | null = null;
let initPromise: Promise<void> | null = null;
let disabled = false;

function getPool() {
  if (disabled) {
    return null;
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    disabled = true;
    return null;
  }

  if (!pool) {
    pool = new Pool({ connectionString });
  }
  return pool;
}

async function ensureTable() {
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const currentPool = getPool();
    if (!currentPool) {
      return;
    }

    await currentPool.query(`
      CREATE TABLE IF NOT EXISTS signaling_events (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        type TEXT NOT NULL,
        room_id TEXT NOT NULL,
        peer_id TEXT,
        target_peer_id TEXT,
        payload JSONB
      );
    `);
  })().catch((error) => {
    console.error("Failed to initialize signaling_events table:", error);
    disabled = true;
  });

  return initPromise;
}

export async function logEvent(event: EventPayload) {
  const currentPool = getPool();
  if (!currentPool || disabled) {
    return;
  }

  await ensureTable();
  if (disabled) {
    return;
  }

  try {
    await currentPool.query(
      `INSERT INTO signaling_events (type, room_id, peer_id, target_peer_id, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        event.type,
        event.roomId,
        event.peerId ?? null,
        event.targetPeerId ?? null,
        event.payload ? JSON.stringify(event.payload) : null,
      ],
    );
  } catch (error) {
    console.error("Failed to write signaling event:", error);
  }
}
