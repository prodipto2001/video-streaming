# Local CCTV Stream (MVP)

Browser-based CCTV app where one phone acts as the camera (host) and other phones on the same Wi-Fi watch the live stream.

## Tech

- Next.js App Router (single app for UI + signaling APIs)
- WebRTC peer connections for media
- REST polling signaling with Redis room/message store
- Optional Postgres signaling event log

## Run

```bash
npm install
npm run dev
```

Open `http://<your-laptop-ip>:3000` on phones in the same Wi-Fi network.

## Production Deploy

Use [DEPLOYMENT.md](./DEPLOYMENT.md) for full production steps (app host + Redis + Postgres + coturn).
Before deploy:

```bash
npm run verify:env
npm run build
```

## Environment

Copy `.env.example` to `.env.local` and set values:

- `REDIS_URL`: required for production signaling/rooms.
- `DATABASE_URL`: optional, stores signaling events in Postgres.
- `ROOM_TOKEN_SECRET`: required in production for signed room join tokens.
- `TRUST_PROXY`: set `true` only behind trusted proxy (for correct IP-based rate limits).
- `CORS_ALLOWED_ORIGINS`: optional comma-separated cross-origin allowlist for `/api`.
- `NEXT_PUBLIC_STUN_URLS`: comma-separated STUN URLs.
- `TURN_URLS`: comma-separated TURN URLs for ephemeral credentials.
- `TURN_SHARED_SECRET`: shared secret for coturn `use-auth-secret`.
- `TURN_TTL_SECONDS`: ephemeral TURN credential TTL in seconds.
- `NEXT_PUBLIC_TURN_*`: optional static TURN fallback only.

Room joins now support signed viewer tokens via QR/join link.

## Usage

1. On iPhone camera device, open app and click `Use as Camera`.
2. Copy the generated room code.
3. On viewer phone, enter room code and click `Watch Camera`.
4. Click `End Session` to stop streaming.

## Notes

- Room/signaling data uses Redis (`lib/server/roomStore.ts`).
- Signaling events are written to Postgres if `DATABASE_URL` is set.
- This build focuses on live stream + talkback, not recording/auth.
- Signaling/room APIs have IP-based rate limiting (Redis-backed when available).
- Health diagnostics endpoint available at `/api/health` (also shown in UI).
- Security middleware adds production headers + API CORS preflight handling.

## Coturn Quick Start

Example Docker run:

```bash
docker run -d --name coturn \
  -p 3478:3478 -p 3478:3478/udp \
  instrumentisto/coturn \
  -n --log-file=stdout --fingerprint --use-auth-secret \
  --static-auth-secret=replace-with-turn-shared-secret \
  --realm=your-turn-hostname \
  --total-quota=100
```

Then set:

- `TURN_URLS=turn:your-turn-hostname:3478?transport=udp,turn:your-turn-hostname:3478?transport=tcp`
- `TURN_SHARED_SECRET=replace-with-turn-shared-secret`
- `TURN_TTL_SECONDS=600`

The app now fetches short-lived TURN credentials from `/api/turn/credentials`.
