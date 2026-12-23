const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, "public")));

const ALLOWED = new Set(["FWD", "BACK", "PUNCH", "KICK", "HADOUKEN", "BLOCK"]);
const FLOOR_Y = 285;
const ARENA_MIN_X = 70;
const ARENA_MAX_X = 730;

function createFighter(slot, id, isBot = false) {
  const isP1 = slot === 0;
  return {
    slot,
    id,
    name: isBot ? "CPU" : isP1 ? "P1" : "P2",
    isBot,
    x: isP1 ? 180 : 620,
    facing: isP1 ? 1 : -1,
    hp: 100,
    meter: 30,
    action: "IDLE",
    blocking: false,
    ko: false,
    queue: [],
    cooldown: 0,
    hurtTimer: 0
  };
}

function makeBotQueue() {
  const pool = ["FWD", "PUNCH", "KICK", "BLOCK", "BACK", "HADOUKEN"];
  return Array.from({ length: 10 }, () => pool[Math.floor(Math.random() * pool.length)]);
}

const room = {
  players: [null, null],
  projectiles: [],
  tickCount: 0
};

function ensureBot() {
  if (!room.players[0] && !room.players[1]) {
    room.players[0] = createFighter(0, "bot-0", true);
    room.players[1] = createFighter(1, "bot-1", true);
    room.players[0].queue = makeBotQueue();
    room.players[1].queue = makeBotQueue();
    return;
  }
  if (room.players[0] && !room.players[1]) {
    room.players[1] = createFighter(1, "bot-1", true);
    room.players[1].queue = makeBotQueue();
  } else if (!room.players[0] && room.players[1]) {
    room.players[0] = createFighter(0, "bot-0", true);
    room.players[0].queue = makeBotQueue();
  }
}

function resetMatch() {
  room.projectiles = [];
  for (let i = 0; i < 2; i++) {
    const f = room.players[i];
    if (!f) continue;
    const fresh = createFighter(i, f.id, f.isBot);
    Object.assign(f, fresh);
    if (f.isBot) f.queue = makeBotQueue();
  }
  ensureBot();
}

function applyHit(target, dmg, kb, dir) {
  if (!target || target.ko) return;
  const blocked = target.blocking;
  const realDmg = blocked ? Math.ceil(dmg * 0.25) : dmg;
  target.hp = Math.max(0, target.hp - realDmg);
  target.x = Math.max(ARENA_MIN_X, Math.min(ARENA_MAX_X, target.x + dir * (blocked ? kb * 0.4 : kb)));
  target.action = blocked ? "GUARD" : "HURT";
  target.hurtTimer = 6;
  if (target.hp <= 0) {
    target.ko = true;
    target.action = "KO";
  }
}

function stepFighter(f, opp) {
  if (!f || f.ko) return;

  if (f.hurtTimer > 0) {
    f.hurtTimer--;
    if (f.hurtTimer === 0) f.action = "IDLE";
    return;
  }

  if (f.cooldown > 0) {
    f.cooldown--;
    if (f.cooldown === 0) {
      f.blocking = false;
      f.action = "IDLE";
    }
    return;
  }

  if (f.isBot && f.queue.length === 0) {
    f.queue = makeBotQueue();
  }

  const cmd = f.queue.shift();
  if (!cmd) {
    f.blocking = false;
    f.action = "IDLE";
    return;
  }

  f.blocking = false;
  f.action = cmd;

  if (cmd === "FWD") {
    f.x = Math.max(ARENA_MIN_X, Math.min(ARENA_MAX_X, f.x + f.facing * 52));
    f.cooldown = 6;
  } else if (cmd === "BACK") {
    f.x = Math.max(ARENA_MIN_X, Math.min(ARENA_MAX_X, f.x - f.facing * 42));
    f.cooldown = 6;
  } else if (cmd === "BLOCK") {
    f.blocking = true;
    f.cooldown = 12;
  } else if (cmd === "PUNCH") {
    f.cooldown = 9;
    if (opp && Math.abs(opp.x - f.x) < 95) {
      applyHit(opp, 10, 24, f.facing);
      f.meter = Math.min(100, f.meter + 15);
    }
  } else if (cmd === "KICK") {
    f.cooldown = 12;
    if (opp && Math.abs(opp.x - f.x) < 120) {
      applyHit(opp, 16, 38, f.facing);
      f.meter = Math.min(100, f.meter + 20);
    }
  } else if (cmd === "HADOUKEN") {
    f.cooldown = 14;
    if (f.meter >= 30) {
      f.meter -= 30;
      room.projectiles.push({
        ownerSlot: f.slot,
        x: f.x + f.facing * 36,
        vx: f.facing * 12,
        dmg: 22
      });
    } else {
      f.action = "IDLE";
    }
  }
}

ensureBot();

setInterval(() => {
  room.tickCount++;
  const p0 = room.players[0];
  const p1 = room.players[1];

  if (p0 && p1 && !p0.ko && !p1.ko) {
    p0.facing = p1.x >= p0.x ? 1 : -1;
    p1.facing = p0.x >= p1.x ? 1 : -1;
    stepFighter(p0, p1);
    stepFighter(p1, p0);
  }

  for (let i = room.projectiles.length - 1; i >= 0; i--) {
    const pr = room.projectiles[i];
    pr.x += pr.vx;
    const target = room.players[pr.ownerSlot === 0 ? 1 : 0];
    if (target && !target.ko && Math.abs(target.x - pr.x) < 34) {
      applyHit(target, pr.dmg, 28, Math.sign(pr.vx));
      room.projectiles.splice(i, 1);
    } else if (pr.x < 0 || pr.x > 800) {
      room.projectiles.splice(i, 1);
    }
  }

  io.emit("state", {
    floorY: FLOOR_Y,
    players: room.players.map((f) =>
      f
        ? {
            slot: f.slot,
            name: f.name,
            isBot: f.isBot,
            x: f.x,
            facing: f.facing,
            hp: f.hp,
            meter: f.meter,
            action: f.action,
            blocking: f.blocking,
            ko: f.ko,
            queueLen: f.queue.length
          }
        : null
    ),
    projectiles: room.projectiles
  });
}, 30);

io.on("connection", (socket) => {
  let assignedSlot = -1;
  if (!room.players[0] || room.players[0].isBot) {
    assignedSlot = 0;
  } else if (!room.players[1] || room.players[1].isBot) {
    assignedSlot = 1;
  }

  if (assignedSlot === -1) {
    socket.emit("full");
    return;
  }

  room.players[assignedSlot] = createFighter(assignedSlot, socket.id, false);
  ensureBot();
  socket.emit("joined", { slot: assignedSlot });

  socket.on("submitScript", (lines) => {
    const f = room.players[assignedSlot];
    if (!f || f.isBot || !Array.isArray(lines)) return;
    const cleaned = lines
      .map((s) => String(s || "").trim().toUpperCase())
      .filter((s) => ALLOWED.has(s))
      .slice(0, 16);
    f.queue = cleaned;
  });

  socket.on("resetMatch", () => {
    resetMatch();
  });

  socket.on("disconnect", () => {
    if (room.players[assignedSlot] && room.players[assignedSlot].id === socket.id) {
      room.players[assignedSlot] = null;
      ensureBot();
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
