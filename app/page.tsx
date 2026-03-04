"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState } from "react";

type Mode = "idle" | "host" | "viewer";
type SignalType = "viewer-join" | "offer" | "answer" | "ice-candidate" | "host-left";

type SignalMessage = {
  id: string;
  roomId: string;
  type: SignalType;
  from: string;
  to: string;
  payload?: unknown;
  createdAt: number;
};

type PollResponse = {
  messages: SignalMessage[];
};

type HealthStatus = "ok" | "warn" | "error";

type HealthReport = {
  timestamp: string;
  overall: HealthStatus;
  services: {
    redis: { status: HealthStatus; message: string };
    postgres: { status: HealthStatus; message: string };
    turn: { status: HealthStatus; message: string };
    roomToken: { status: HealthStatus; message: string };
  };
};

function parseIceUrls(csv: string | undefined) {
  return (csv ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function createBaseIceServers(): RTCIceServer[] {
  const stunUrls = parseIceUrls(process.env.NEXT_PUBLIC_STUN_URLS);
  const turnUrls = parseIceUrls(process.env.NEXT_PUBLIC_TURN_URLS);
  const turnUsername = process.env.NEXT_PUBLIC_TURN_USERNAME;
  const turnCredential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL;

  const servers: RTCIceServer[] = [];
  if (stunUrls.length > 0) {
    servers.push({ urls: stunUrls });
  } else {
    servers.push({ urls: ["stun:stun.l.google.com:19302"] });
  }

  if (turnUrls.length > 0 && turnUsername && turnCredential) {
    servers.push({
      urls: turnUrls,
      username: turnUsername,
      credential: turnCredential,
    });
  }

  return servers;
}

const baseIceServers = createBaseIceServers();

async function postJson<T>(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? "Request failed");
  }

  return data;
}

async function sendSignal(
  roomId: string,
  from: string,
  to: string,
  type: SignalType,
  payload?: unknown,
) {
  await postJson("/api/signal/send", { roomId, from, to, type, payload });
}

export default function Home() {
  const [mode, setMode] = useState<Mode>("idle");
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState("");
  const [roomId, setRoomId] = useState("");
  const [joinInput, setJoinInput] = useState("");
  const [origin, setOrigin] = useState("");
  const [viewerToken, setViewerToken] = useState("");

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  const localStreamRef = useRef<MediaStream | null>(null);
  const viewerLocalStreamRef = useRef<MediaStream | null>(null);
  const viewerPcRef = useRef<RTCPeerConnection | null>(null);
  const hostPeerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const hostRemoteAudioRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const pollIntervalRef = useRef<number | null>(null);
  const roomIdRef = useRef("");
  const peerIdRef = useRef("");
  const hostIdRef = useRef("");
  const viewerTokenRef = useRef("");
  const iceConfigRef = useRef<RTCConfiguration>({ iceServers: baseIceServers });
  const turnExpiresAtRef = useRef(0);
  const [micEnabled, setMicEnabled] = useState(true);
  const [copied, setCopied] = useState(false);
  const [healthReport, setHealthReport] = useState<HealthReport | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState("");

  const canStartHost = useMemo(() => mode !== "host", [mode]);
  const canJoin = useMemo(() => mode !== "viewer", [mode]);
  const joinUrl = useMemo(() => {
    if (!roomId || !origin) {
      return "";
    }
    if (viewerToken) {
      return `${origin}/?room=${roomId}&token=${encodeURIComponent(viewerToken)}`;
    }
    return `${origin}/?room=${roomId}`;
  }, [origin, roomId, viewerToken]);
  const qrImageUrl = useMemo(() => {
    if (!joinUrl) {
      return "";
    }
    return `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(joinUrl)}`;
  }, [joinUrl]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
      const roomFromQuery = new URLSearchParams(window.location.search)
        .get("room")
        ?.trim()
        .toUpperCase();
      const tokenFromQuery = new URLSearchParams(window.location.search)
        .get("token")
        ?.trim();
      if (roomFromQuery) {
        setJoinInput(roomFromQuery);
      }
      if (tokenFromQuery) {
        setViewerToken(tokenFromQuery);
        viewerTokenRef.current = tokenFromQuery;
      }
    }

    return () => {
      stopSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function copyJoinLink() {
    if (!joinUrl) {
      return;
    }
    await navigator.clipboard.writeText(joinUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  async function runDiagnostics() {
    setHealthLoading(true);
    setHealthError("");
    try {
      const response = await fetch("/api/health");
      const data = (await response.json()) as HealthReport & { error?: string };
      if (!response.ok) {
        throw new Error(data.error ?? "Health check failed");
      }
      setHealthReport(data);
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : "Health check failed");
    } finally {
      setHealthLoading(false);
    }
  }

  async function refreshTurnCredentials(activeRoomId: string, token: string) {
    if (!activeRoomId || !token) {
      iceConfigRef.current = { iceServers: baseIceServers };
      turnExpiresAtRef.current = 0;
      return;
    }

    try {
      const response = await postJson<{ iceServers: RTCIceServer[]; expiresAt: number }>(
        "/api/turn/credentials",
        { roomId: activeRoomId, token },
      );
      iceConfigRef.current = {
        iceServers: [...baseIceServers, ...response.iceServers],
      };
      turnExpiresAtRef.current = response.expiresAt;
    } catch {
      iceConfigRef.current = { iceServers: baseIceServers };
      turnExpiresAtRef.current = 0;
    }
  }

  async function ensureFreshTurnCredentials(activeRoomId: string, token: string) {
    const refreshThresholdMs = 30 * 1000;
    if (
      turnExpiresAtRef.current > 0 &&
      Date.now() < turnExpiresAtRef.current - refreshThresholdMs
    ) {
      return;
    }
    await refreshTurnCredentials(activeRoomId, token);
  }

  async function startHost() {
    setError("");
    setStatus("Requesting camera...");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      const createdRoom = await postJson<{
        roomId: string;
        hostId: string;
        viewerToken: string;
      }>(
        "/api/rooms/create",
        {},
      );

      localStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      setMode("host");
      setRoomId(createdRoom.roomId);
      setViewerToken(createdRoom.viewerToken);
      viewerTokenRef.current = createdRoom.viewerToken;
      roomIdRef.current = createdRoom.roomId;
      peerIdRef.current = createdRoom.hostId;
      hostIdRef.current = createdRoom.hostId;
      await ensureFreshTurnCredentials(createdRoom.roomId, createdRoom.viewerToken);
      setStatus("Live: waiting for viewers");

      startPolling(createdRoom.roomId, createdRoom.hostId, handleHostMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start host mode");
      setStatus("Failed to start host");
      stopLocalMedia();
    }
  }

  async function joinAsViewer() {
    setError("");
    const normalizedRoomId = joinInput.trim().toUpperCase();
    if (!normalizedRoomId) {
      setError("Enter a room code");
      return;
    }

    try {
      setStatus("Joining room...");
      const joined = await postJson<{ roomId: string; peerId: string; hostId: string }>(
        "/api/rooms/join",
        { roomId: normalizedRoomId, token: viewerToken || undefined },
      );

      setMode("viewer");
      setRoomId(joined.roomId);
      roomIdRef.current = joined.roomId;
      peerIdRef.current = joined.peerId;
      hostIdRef.current = joined.hostId;
      await ensureFreshTurnCredentials(joined.roomId, viewerTokenRef.current);
      setStatus("Waiting for host stream...");

      try {
        viewerLocalStreamRef.current = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch {
        setError("Mic permission denied. You can still listen to the host.");
      }

      await sendSignal(joined.roomId, joined.peerId, joined.hostId, "viewer-join");
      startPolling(joined.roomId, joined.peerId, handleViewerMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to join room");
      setStatus("Join failed");
    }
  }

  function startPolling(
    activeRoomId: string,
    activePeerId: string,
    onMessage: (message: SignalMessage) => Promise<void>,
  ) {
    stopPolling();

    const poll = async () => {
      try {
        const response = await fetch(
          `/api/signal/poll?roomId=${activeRoomId}&peerId=${activePeerId}`,
        );
        if (!response.ok) {
          return;
        }
        const data = (await response.json()) as PollResponse;
        for (const message of data.messages) {
          await onMessage(message);
        }
      } catch {
        setStatus("Reconnecting...");
      }
    };

    poll().catch(() => undefined);
    pollIntervalRef.current = window.setInterval(() => {
      poll().catch(() => undefined);
    }, 1000);
  }

  function stopPolling() {
    if (pollIntervalRef.current !== null) {
      window.clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  }

  async function handleHostMessage(message: SignalMessage) {
    if (message.type === "viewer-join") {
      await startHostPeer(message.from);
      return;
    }

    if (message.type === "answer") {
      const pc = hostPeerConnectionsRef.current.get(message.from);
      if (!pc || !message.payload) {
        return;
      }
      await pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
      return;
    }

    if (message.type === "ice-candidate") {
      const pc = hostPeerConnectionsRef.current.get(message.from);
      if (!pc || !message.payload) {
        return;
      }
      await pc.addIceCandidate(message.payload as RTCIceCandidateInit);
    }
  }

  async function startHostPeer(viewerId: string) {
    if (!localStreamRef.current) {
      return;
    }

    if (hostPeerConnectionsRef.current.has(viewerId)) {
      return;
    }

    await ensureFreshTurnCredentials(roomIdRef.current, viewerTokenRef.current);
    const pc = new RTCPeerConnection(iceConfigRef.current);
    hostPeerConnectionsRef.current.set(viewerId, pc);

    for (const track of localStreamRef.current.getTracks()) {
      pc.addTrack(track, localStreamRef.current);
    }

    pc.onicecandidate = async (event) => {
      if (!event.candidate) {
        return;
      }
      await sendSignal(
        roomIdRef.current,
        peerIdRef.current,
        viewerId,
        "ice-candidate",
        event.candidate.toJSON(),
      );
    };

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (!stream) {
        return;
      }
      let audio = hostRemoteAudioRef.current.get(viewerId);
      if (!audio) {
        audio = document.createElement("audio");
        audio.autoplay = true;
        audio.setAttribute("playsinline", "true");
        hostRemoteAudioRef.current.set(viewerId, audio);
      }
      audio.srcObject = stream;
      audio.play().catch(() => undefined);
      setStatus("Two-way audio active");
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        setStatus("Live with viewer connected (audio + video)");
      }
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        hostPeerConnectionsRef.current.delete(viewerId);
        const remoteAudio = hostRemoteAudioRef.current.get(viewerId);
        if (remoteAudio) {
          remoteAudio.srcObject = null;
          hostRemoteAudioRef.current.delete(viewerId);
        }
        pc.close();
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await sendSignal(roomIdRef.current, peerIdRef.current, viewerId, "offer", offer);
  }

  async function handleViewerMessage(message: SignalMessage) {
    if (message.type === "host-left") {
      setStatus("Host ended the stream");
      setError("Host disconnected");
      closeViewerPeer();
      return;
    }

    if (message.type === "offer") {
      await handleOffer(message);
      return;
    }

    if (message.type === "ice-candidate" && viewerPcRef.current && message.payload) {
      await viewerPcRef.current.addIceCandidate(message.payload as RTCIceCandidateInit);
    }
  }

  async function handleOffer(message: SignalMessage) {
    closeViewerPeer();
    await ensureFreshTurnCredentials(roomIdRef.current, viewerTokenRef.current);
    const pc = new RTCPeerConnection(iceConfigRef.current);
    viewerPcRef.current = pc;

    if (viewerLocalStreamRef.current) {
      for (const track of viewerLocalStreamRef.current.getTracks()) {
        pc.addTrack(track, viewerLocalStreamRef.current);
      }
    }

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (stream && remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = stream;
        setStatus("Viewing live stream (audio + video)");
      }
    };

    pc.onicecandidate = async (event) => {
      if (!event.candidate) {
        return;
      }
      await sendSignal(
        roomIdRef.current,
        peerIdRef.current,
        hostIdRef.current,
        "ice-candidate",
        event.candidate.toJSON(),
      );
    };

    await pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await sendSignal(
      roomIdRef.current,
      peerIdRef.current,
      hostIdRef.current,
      "answer",
      answer,
    );
  }

  function closeViewerPeer() {
    if (viewerPcRef.current) {
      viewerPcRef.current.close();
      viewerPcRef.current = null;
    }

    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
  }

  function stopViewerLocalMedia() {
    if (viewerLocalStreamRef.current) {
      for (const track of viewerLocalStreamRef.current.getTracks()) {
        track.stop();
      }
      viewerLocalStreamRef.current = null;
    }
  }

  function setTrackEnabled(stream: MediaStream | null, enabled: boolean) {
    if (!stream) {
      return;
    }
    for (const track of stream.getAudioTracks()) {
      track.enabled = enabled;
    }
  }

  function toggleMic() {
    const next = !micEnabled;
    setMicEnabled(next);
    if (mode === "host") {
      setTrackEnabled(localStreamRef.current, next);
      return;
    }
    if (mode === "viewer") {
      setTrackEnabled(viewerLocalStreamRef.current, next);
    }
  }

  function stopLocalMedia() {
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        track.stop();
      }
      localStreamRef.current = null;
    }
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
  }

  async function stopSession() {
    stopPolling();

    for (const [, pc] of hostPeerConnectionsRef.current) {
      pc.close();
    }
    hostPeerConnectionsRef.current.clear();

    closeViewerPeer();
    stopLocalMedia();
    stopViewerLocalMedia();

    for (const [, audio] of hostRemoteAudioRef.current) {
      audio.srcObject = null;
    }
    hostRemoteAudioRef.current.clear();

    if (roomIdRef.current && peerIdRef.current) {
      try {
        await postJson("/api/rooms/leave", {
          roomId: roomIdRef.current,
          peerId: peerIdRef.current,
        });
      } catch {
        // Ignore network errors during cleanup.
      }
    }

    setMode("idle");
    setStatus("Ready");
    setRoomId("");
    setViewerToken("");
    viewerTokenRef.current = "";
    setMicEnabled(true);
    iceConfigRef.current = { iceServers: baseIceServers };
    turnExpiresAtRef.current = 0;
    roomIdRef.current = "";
    peerIdRef.current = "";
    hostIdRef.current = "";
  }

  return (
    <main className="min-h-screen bg-neutral-100 px-4 py-6 text-neutral-900 sm:px-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <header className="rounded-2xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Local CCTV</h1>
              <p className="mt-1 text-sm text-neutral-600">
                Use one phone as camera and watch from another on same Wi-Fi.
              </p>
            </div>
            <span className="rounded-full border border-neutral-200 bg-neutral-50 px-3 py-1 text-xs font-medium text-neutral-700">
              {mode === "idle" ? "Idle" : mode === "host" ? "Host" : "Viewer"}
            </span>
          </div>
        </header>

        <section className="grid gap-3 rounded-2xl border border-neutral-200 bg-white p-5">
          <div className="text-sm">
            <span className="font-medium text-neutral-900">Status:</span>{" "}
            <span className="text-neutral-700">{status}</span>
          </div>
          {roomId && (
            <div className="text-sm">
              <span className="font-medium text-neutral-900">Room Code:</span>{" "}
              <span className="rounded-md bg-neutral-100 px-2 py-1 font-mono text-neutral-800">
                {roomId}
              </span>
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}
          {mode === "host" && joinUrl && qrImageUrl && (
            <div className="mt-1 grid gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
              <div className="text-sm font-medium text-neutral-800">
                Scan to join
              </div>
              <Image
                src={qrImageUrl}
                alt="Room join QR code"
                width={176}
                height={176}
                unoptimized
                className="h-44 w-44 rounded-md border border-neutral-200 bg-white"
              />
              <div className="break-all text-xs text-neutral-600">{joinUrl}</div>
              <button
                type="button"
                onClick={() => copyJoinLink().catch(() => undefined)}
                className="w-fit rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100"
              >
                {copied ? "Copied" : "Copy Join Link"}
              </button>
            </div>
          )}
        </section>

        <section className="grid gap-3 rounded-2xl border border-neutral-200 bg-white p-5">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => startHost().catch(() => undefined)}
              disabled={!canStartHost}
              className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              Use as Camera
            </button>
            <button
              type="button"
              onClick={() => stopSession().catch(() => undefined)}
              className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-100"
            >
              End Session
            </button>
            <button
              type="button"
              onClick={toggleMic}
              disabled={mode === "idle"}
              className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {micEnabled ? "Mute My Mic" : "Unmute My Mic"}
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              value={joinInput}
              onChange={(event) => setJoinInput(event.target.value.toUpperCase())}
              placeholder="Enter room code"
              className="min-w-52 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-500"
            />
            <button
              type="button"
              onClick={() => joinAsViewer().catch(() => undefined)}
              disabled={!canJoin}
              className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              Watch Camera
            </button>
          </div>
        </section>

        <section className="grid gap-4 rounded-2xl border border-neutral-200 bg-white p-5">
          <div>
            <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-neutral-500">
              Host Preview
            </h2>
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className="aspect-video w-full rounded-lg border border-neutral-200 bg-black object-cover"
            />
          </div>

          <div>
            <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-neutral-500">
              Viewer Feed
            </h2>
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className="aspect-video w-full rounded-lg border border-neutral-200 bg-black object-cover"
            />
          </div>
        </section>

        <section className="grid gap-3 rounded-2xl border border-neutral-200 bg-white p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-medium uppercase tracking-wide text-neutral-500">
              Diagnostics
            </h2>
            <button
              type="button"
              onClick={() => runDiagnostics().catch(() => undefined)}
              disabled={healthLoading}
              className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {healthLoading ? "Checking..." : "Run Diagnostics"}
            </button>
          </div>

          {healthError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {healthError}
            </div>
          )}

          {healthReport && (
            <div className="grid gap-2 text-sm">
              <div>
                <span className="font-medium">Overall:</span>{" "}
                <span className="uppercase">{healthReport.overall}</span>
              </div>
              <div>
                <span className="font-medium">Checked:</span>{" "}
                {new Date(healthReport.timestamp).toLocaleString()}
              </div>
              <div className="grid gap-1 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
                <div>
                  <span className="font-medium">Redis:</span>{" "}
                  {healthReport.services.redis.status} - {healthReport.services.redis.message}
                </div>
                <div>
                  <span className="font-medium">Postgres:</span>{" "}
                  {healthReport.services.postgres.status} -{" "}
                  {healthReport.services.postgres.message}
                </div>
                <div>
                  <span className="font-medium">TURN:</span>{" "}
                  {healthReport.services.turn.status} - {healthReport.services.turn.message}
                </div>
                <div>
                  <span className="font-medium">Room Token:</span>{" "}
                  {healthReport.services.roomToken.status} -{" "}
                  {healthReport.services.roomToken.message}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
