"use strict";
// ============================================================
//  SERVIDOR MULTIJUGADOR - ETAPA 1
//  Salas en memoria, posiciones en tiempo real y chat.
//  Nada se guarda: al apagar el servidor todo se pierde.
// ============================================================
const http = require("http");
const { WebSocketServer } = require("ws");

// ---------- Configuración (puedes cambiar estos valores) ----------
const PORT = Number(process.env.PORT) || 8080;
const MAX_PLAYERS_PER_ROOM = 8;   // jugadores por sala
const WORLD_W = 1280;             // ancho del cuarto (px) -> pon el de tu room
const WORLD_H = 720;              // alto del cuarto (px)  -> pon el de tu room
const TICK_MS = 66;               // ~15 envíos de posiciones por segundo
const MAX_NAME = 16;
const MAX_CHAT = 100;
const CHAT_COOLDOWN_MS = 400;     // anti-spam

// ---------- Estado en memoria ----------
const rooms = new Map();          // código -> { code, auto, players: Map(id -> player) }
let nextPlayerId = 1;

// ---------- Utilidades ----------
// Cada mensaje del servidor termina en "\n". El juego usa ese salto de línea
// para separar mensajes aunque lleguen pegados.
function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj) + "\n");
}

function broadcast(room, obj, exceptId = null) {
  for (const p of room.players.values()) {
    if (p.id !== exceptId) send(p.ws, obj);
  }
}

function cleanText(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
    .slice(0, max);
}

function clamp(n, min, max) {
  return Math.min(Math.max(n, min), max);
}

function randomCode() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function createRoom(code, auto) {
  const room = { code, auto, players: new Map() };
  rooms.set(code, room);
  console.log(`[sala] creada ${code} (${auto ? "automática" : "por código"})`);
  return room;
}

// Matchmaking sencillo:
//  - Con código: entra a esa sala (la crea si no existe).
//  - Sin código: busca una sala automática con espacio; si no hay, crea otra.
function findRoom(requestedCode) {
  const code = cleanText(requestedCode, 8).toUpperCase();
  if (code) {
    const room = rooms.get(code) || createRoom(code, false);
    return room.players.size < MAX_PLAYERS_PER_ROOM ? room : null;
  }
  for (const room of rooms.values()) {
    if (room.auto && room.players.size < MAX_PLAYERS_PER_ROOM) return room;
  }
  return createRoom(randomCode(), true);
}

function removePlayer(ws) {
  const player = ws.player;
  if (!player) return;
  const room = player.room;
  room.players.delete(player.id);
  broadcast(room, { t: "left", id: player.id });
  console.log(`[sala ${room.code}] salió ${player.name} (quedan ${room.players.size})`);
  if (room.players.size === 0) {
    rooms.delete(room.code);
    console.log(`[sala] cerrada ${room.code}`);
  }
  ws.player = null;
}

// ---------- Manejo de mensajes ----------
function handleJoin(ws, msg) {
  if (ws.player) return; // ya está dentro

  const room = findRoom(msg.room);
  if (!room) {
    send(ws, { t: "error", msg: "La sala esta llena" });
    return;
  }

  const id = nextPlayerId++;
  const player = {
    id,
    name: cleanText(msg.name, MAX_NAME) || `Jugador${id}`,
    x: Math.round(WORLD_W / 2 + (Math.random() * 200 - 100)),
    y: Math.round(WORLD_H / 2 + (Math.random() * 200 - 100)),
    ws,
    room,
    dirty: false,
    lastChat: 0,
  };

  ws.player = player;
  const others = [...room.players.values()].map((p) => ({ id: p.id, name: p.name, x: p.x, y: p.y }));
  room.players.set(id, player);

  send(ws, { t: "welcome", id, room: room.code, x: player.x, y: player.y, players: others });
  broadcast(room, { t: "joined", p: { id, name: player.name, x: player.x, y: player.y } }, id);
  console.log(`[sala ${room.code}] entró ${player.name} (hay ${room.players.size})`);
}

function handleMove(ws, msg) {
  const p = ws.player;
  if (!p) return;
  const x = Number(msg.x);
  const y = Number(msg.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  p.x = clamp(Math.round(x), 0, WORLD_W);
  p.y = clamp(Math.round(y), 0, WORLD_H);
  p.dirty = true;
}

function handleChat(ws, msg) {
  const p = ws.player;
  if (!p) return;
  const now = Date.now();
  if (now - p.lastChat < CHAT_COOLDOWN_MS) return;
  const text = cleanText(msg.text, MAX_CHAT);
  if (!text) return;
  p.lastChat = now;
  broadcast(p.room, { t: "chat", id: p.id, name: p.name, text });
}

// ---------- Servidor ----------
// Servidor HTTP: responde "ok" en la dirección normal (sirve para despertar el
// servidor en la nube desde el navegador) y deja pasar las conexiones WebSocket.
const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(`Servidor del juego activo. Salas abiertas: ${rooms.size}\n`);
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: 1024 });

wss.on("connection", (ws) => {
  ws.player = null;
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (data, isBinary) => {
    let msg;
    try {
      msg = JSON.parse(isBinary ? Buffer.from(data).toString() : data.toString());
    } catch {
      return; // mensaje inválido: se ignora
    }
    if (!msg || typeof msg.t !== "string") return;

    switch (msg.t) {
      case "join": handleJoin(ws, msg); break;
      case "move": handleMove(ws, msg); break;
      case "chat": handleChat(ws, msg); break;
    }
  });

  ws.on("close", () => removePlayer(ws));
  ws.on("error", () => removePlayer(ws));
});

// Envía las posiciones que cambiaron, solo a los de la misma sala.
setInterval(() => {
  for (const room of rooms.values()) {
    const changed = [];
    for (const p of room.players.values()) {
      if (p.dirty) {
        changed.push({ id: p.id, x: p.x, y: p.y });
        p.dirty = false;
      }
    }
    if (changed.length > 0) broadcast(room, { t: "state", p: changed });
  }
}, TICK_MS);

// Detecta conexiones muertas (por ejemplo, alguien cerró el juego a la fuerza).
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor escuchando en el puerto ${PORT}`);
});
