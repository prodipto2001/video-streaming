# Deployment Guide

## 1. Prerequisites

- App domain (example: `app.example.com`)
- TURN domain (example: `turn.example.com`)
- Managed Redis (Upstash/Redis Cloud)
- Managed Postgres (Neon/Supabase/Railway PG)
- One small VPS for coturn

## 2. Production Environment Variables

Set these on your app host:

```env
NODE_ENV=production
TRUST_PROXY=true
CORS_ALLOWED_ORIGINS=https://app.example.com

REDIS_URL=rediss://...
DATABASE_URL=postgresql://...
ROOM_TOKEN_SECRET=long-random-secret

NEXT_PUBLIC_STUN_URLS=stun:stun.l.google.com:19302
TURN_URLS=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp
TURN_SHARED_SECRET=same-secret-used-in-coturn
TURN_TTL_SECONDS=600
```

Run:

```bash
npm run verify:env
```

## 3. Deploy App (Railway/Render/Vercel)

1. Push repository to GitHub.
2. Create a new service from repo.
3. Build command: `npm run build`
4. Start command: `npm run start`
5. Set all env vars above.
6. Keep service always on (no sleep).

## 4. Deploy App With Docker (optional)

```bash
docker build -t local-cctv .
docker run -d --name local-cctv -p 3000:3000 --env-file .env.production local-cctv
```

## 5. Setup Coturn (VPS)

Install:

```bash
sudo apt update
sudo apt install -y coturn
```

Configure `/etc/turnserver.conf`:

```conf
listening-port=3478
fingerprint
use-auth-secret
static-auth-secret=replace-with-long-shared-secret
realm=turn.example.com
no-loopback-peers
no-multicast-peers
```

Enable and start:

```bash
sudo sed -i 's/^#TURNSERVER_ENABLED=0/TURNSERVER_ENABLED=1/' /etc/default/coturn
sudo systemctl enable coturn
sudo systemctl restart coturn
```

Open firewall ports:

- `3478/tcp`
- `3478/udp`
- `49152-65535/udp`

## 6. DNS and HTTPS

- Point `app.example.com` to app host.
- Point `turn.example.com` to TURN VPS.
- Ensure app runs on HTTPS.

## 7. Validation Checklist

1. Open `https://app.example.com`.
2. Click `Run Diagnostics` in app.
3. Confirm Redis/Postgres/TURN/Room Token are `ok`.
4. Start host from one network and join from another network.
5. Confirm video and two-way audio work.
