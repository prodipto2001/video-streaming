import { randomBytes } from "crypto";
import { createClient } from "redis";
import { logEvent } from "@/lib/server/eventLogger";

export type ClientRole = "host" | "viewer";

export type SignalType =
  | "viewer-join"
  | "offer"
  | "answer"
  | "ice-candidate"
  | "host-left";

export type SignalEnvelope = {
  id: string;
  roomId: string;
  type: SignalType;
  from: string;
  to: string;
  payload?: unknown;
  createdAt: number;
};

type Room = {
  id: string;
  hostId?: string;
  participants: Set<string>;
  messageQueues: Map<string, SignalEnvelope[]>;
  createdAt: number;
  updatedAt: number;
};

const ROOM_EXPIRY_MS = 1000 * 60 * 60;
const ROOM_EXPIRY_SECONDS = 60 * 60;
const rooms = new Map<string, Room>();
type AppRedisClient = ReturnType<typeof createClient>;
let redisClient: AppRedisClient | null = null;
let redisConnectPromise: Promise<AppRedisClient | null> | null = null;
let redisUnavailableLogged = false;
let redisErrorLogged = false;

function generateRoomId() {
  return randomBytes(3).toString("hex").toUpperCase();
}

function generateClientId() {
  return randomBytes(8).toString("hex");
}

function roomMetaKey(roomId: string) {
  return `room:${roomId}:meta`;
}

function roomParticipantsKey(roomId: string) {
  return `room:${roomId}:participants`;
}

function roomQueueKey(roomId: string, peerId: string) {
  return `room:${roomId}:queue:${peerId}`;
}

async function getRedisClient() {
  if (redisClient?.isOpen) {
    return redisClient;
  }

  if (redisConnectPromise) {
    return redisConnectPromise;
  }

  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    return null;
  }

  redisConnectPromise = (async () => {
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
          console.error("Redis client error:", error);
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
        console.error("Redis connection failed. Falling back to in-memory store.", error);
        redisUnavailableLogged = true;
      }
      return null;
    } finally {
      redisConnectPromise = null;
    }
  })();

  return redisConnectPromise;
}

async function touchRoom(client: AppRedisClient, roomId: string, peerIds: string[] = []) {
  await client.expire(roomMetaKey(roomId), ROOM_EXPIRY_SECONDS);
  await client.expire(roomParticipantsKey(roomId), ROOM_EXPIRY_SECONDS);
  for (const peerId of peerIds) {
    await client.expire(roomQueueKey(roomId, peerId), ROOM_EXPIRY_SECONDS);
  }
}

function cleanupRooms() {
  const now = Date.now();

  for (const [roomId, room] of rooms.entries()) {
    const isExpired = now - room.updatedAt > ROOM_EXPIRY_MS;
    const isEmpty = room.participants.size === 0;
    if (isExpired || isEmpty) {
      rooms.delete(roomId);
    }
  }
}

export async function createRoom() {
  const redis = await getRedisClient();
  if (redis) {
    let roomId = generateRoomId();
    while ((await redis.exists(roomMetaKey(roomId))) === 1) {
      roomId = generateRoomId();
    }

    const hostId = generateClientId();
    const now = Date.now();

    await redis.hSet(roomMetaKey(roomId), {
      id: roomId,
      hostId,
      createdAt: String(now),
      updatedAt: String(now),
    });
    await redis.sAdd(roomParticipantsKey(roomId), hostId);
    await redis.del(roomQueueKey(roomId, hostId));
    await touchRoom(redis, roomId, [hostId]);

    await logEvent({ type: "room_created", roomId, peerId: hostId });
    return { roomId, hostId };
  }

  cleanupRooms();

  let roomId = generateRoomId();
  while (rooms.has(roomId)) {
    roomId = generateRoomId();
  }

  const hostId = generateClientId();
  const now = Date.now();
  const room: Room = {
    id: roomId,
    hostId,
    participants: new Set([hostId]),
    messageQueues: new Map([[hostId, []]]),
    createdAt: now,
    updatedAt: now,
  };

  rooms.set(roomId, room);
  await logEvent({ type: "room_created", roomId, peerId: hostId });
  return { roomId, hostId };
}

export async function joinRoom(roomId: string, role: ClientRole) {
  const redis = await getRedisClient();
  if (redis) {
    const hostId = await redis.hGet(roomMetaKey(roomId), "hostId");
    if (!hostId) {
      return { error: "Room not found" as const };
    }

    if (role === "host") {
      return { error: "Host already assigned for this room" as const };
    }

    const peerId = generateClientId();
    await redis.sAdd(roomParticipantsKey(roomId), peerId);
    await redis.del(roomQueueKey(roomId, peerId));
    await redis.hSet(roomMetaKey(roomId), { updatedAt: String(Date.now()) });
    await touchRoom(redis, roomId, [peerId, hostId]);

    await logEvent({ type: "room_joined", roomId, peerId, targetPeerId: hostId });
    return { peerId, hostId };
  }

  cleanupRooms();
  const room = rooms.get(roomId);
  if (!room) {
    return { error: "Room not found" as const };
  }

  if (role === "host") {
    return { error: "Host already assigned for this room" as const };
  }

  if (!room.hostId) {
    return { error: "Room does not have an active host" as const };
  }

  const peerId = generateClientId();
  room.participants.add(peerId);
  room.messageQueues.set(peerId, []);
  room.updatedAt = Date.now();
  await logEvent({ type: "room_joined", roomId, peerId, targetPeerId: room.hostId });

  return { peerId, hostId: room.hostId };
}

export async function sendSignal(
  roomId: string,
  from: string,
  to: string,
  type: SignalType,
  payload?: unknown,
) {
  const redis = await getRedisClient();
  if (redis) {
    const fromExists = await redis.sIsMember(roomParticipantsKey(roomId), from);
    const toExists = await redis.sIsMember(roomParticipantsKey(roomId), to);
    if (!fromExists || !toExists) {
      return { error: "Invalid sender or target in room" as const };
    }

    const envelope: SignalEnvelope = {
      id: randomBytes(8).toString("hex"),
      roomId,
      type,
      from,
      to,
      payload,
      createdAt: Date.now(),
    };

    await redis.rPush(roomQueueKey(roomId, to), JSON.stringify(envelope));
    await redis.hSet(roomMetaKey(roomId), { updatedAt: String(Date.now()) });
    await touchRoom(redis, roomId, [from, to]);
    await logEvent({ type: "signal_sent", roomId, peerId: from, targetPeerId: to, payload: { type } });
    return { ok: true as const };
  }

  cleanupRooms();
  const room = rooms.get(roomId);
  if (!room) {
    return { error: "Room not found" as const };
  }

  if (!room.participants.has(from) || !room.participants.has(to)) {
    return { error: "Invalid sender or target in room" as const };
  }

  const queue = room.messageQueues.get(to);
  if (!queue) {
    return { error: "Target queue not found" as const };
  }

  queue.push({
    id: randomBytes(8).toString("hex"),
    roomId,
    type,
    from,
    to,
    payload,
    createdAt: Date.now(),
  });
  room.updatedAt = Date.now();
  await logEvent({ type: "signal_sent", roomId, peerId: from, targetPeerId: to, payload: { type } });

  return { ok: true as const };
}

export async function pollSignals(roomId: string, peerId: string) {
  const redis = await getRedisClient();
  if (redis) {
    const member = await redis.sIsMember(roomParticipantsKey(roomId), peerId);
    if (!member) {
      return { error: "Peer not in room" as const };
    }

    const queueKey = roomQueueKey(roomId, peerId);
    const rawMessages = await redis.lRange(queueKey, 0, -1);
    if (rawMessages.length > 0) {
      await redis.del(queueKey);
    }
    await redis.hSet(roomMetaKey(roomId), { updatedAt: String(Date.now()) });
    await touchRoom(redis, roomId, [peerId]);

    const messages = rawMessages.map((message) => JSON.parse(message) as SignalEnvelope);
    return { messages };
  }

  cleanupRooms();
  const room = rooms.get(roomId);
  if (!room) {
    return { error: "Room not found" as const };
  }

  if (!room.participants.has(peerId)) {
    return { error: "Peer not in room" as const };
  }

  const queue = room.messageQueues.get(peerId) ?? [];
  room.messageQueues.set(peerId, []);
  room.updatedAt = Date.now();

  return { messages: queue };
}

export async function leaveRoom(roomId: string, peerId: string) {
  const redis = await getRedisClient();
  if (redis) {
    const roomExists = (await redis.exists(roomMetaKey(roomId))) === 1;
    if (!roomExists) {
      return;
    }

    await redis.sRem(roomParticipantsKey(roomId), peerId);
    await redis.del(roomQueueKey(roomId, peerId));

    const hostId = await redis.hGet(roomMetaKey(roomId), "hostId");
    const remainingParticipants = await redis.sMembers(roomParticipantsKey(roomId));

    if (hostId === peerId) {
      await redis.hDel(roomMetaKey(roomId), "hostId");
      for (const targetPeerId of remainingParticipants) {
        const envelope: SignalEnvelope = {
          id: randomBytes(8).toString("hex"),
          roomId,
          type: "host-left",
          from: peerId,
          to: targetPeerId,
          createdAt: Date.now(),
        };
        await redis.rPush(roomQueueKey(roomId, targetPeerId), JSON.stringify(envelope));
      }
      await logEvent({ type: "host_left", roomId, peerId });
    }

    if (remainingParticipants.length === 0) {
      await redis.del([roomMetaKey(roomId), roomParticipantsKey(roomId)]);
    } else {
      await redis.hSet(roomMetaKey(roomId), { updatedAt: String(Date.now()) });
      await touchRoom(redis, roomId, remainingParticipants);
    }

    await logEvent({ type: "room_left", roomId, peerId });
    return;
  }

  const room = rooms.get(roomId);
  if (!room) {
    return;
  }

  room.participants.delete(peerId);
  room.messageQueues.delete(peerId);

  if (room.hostId === peerId) {
    room.hostId = undefined;
    for (const targetPeerId of room.participants) {
      const queue = room.messageQueues.get(targetPeerId);
      if (!queue) {
        continue;
      }
      queue.push({
        id: randomBytes(8).toString("hex"),
        roomId,
        type: "host-left",
        from: peerId,
        to: targetPeerId,
        createdAt: Date.now(),
      });
    }
  }

  room.updatedAt = Date.now();
  if (room.participants.size === 0) {
    rooms.delete(roomId);
  }
  await logEvent({ type: "room_left", roomId, peerId });
}
