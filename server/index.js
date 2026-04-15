const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  const parsedEnv = dotenv.parse(fs.readFileSync(envPath));
  for (const [key, value] of Object.entries(parsedEnv)) {
    process.env[key] = value;
  }
} else {
  dotenv.config({ override: true });
}

const express = require("express");
const http = require("http");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Server } = require("socket.io");

const PORT = Number(process.env.PORT) || 5001;
const MAX_PORT_RETRIES = 10;
const JWT_SECRET = process.env.JWT_SECRET || "watchparty-dev-secret";
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
const MONGODB_DB_NAME = process.env.MONGODB_DB_NAME || "watchparty";
const DEFAULT_VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const ROLE_HOST = "host";
const ROLE_MODERATOR = "moderator";
const ROLE_PARTICIPANT = "participant";
const ROLE_VIEWER = "viewer";

const VIDEO_CONTROL_ROLES = new Set([ROLE_HOST, ROLE_MODERATOR]);
const ASSIGNABLE_ROLES = new Set([ROLE_MODERATOR, ROLE_PARTICIPANT, ROLE_VIEWER]);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

const roomParticipants = new Map();
let User;
let Room;

app.use(
  cors({
    origin: "*",
  })
);
app.use(express.json());

async function initializeDatabase() {
  await mongoose.connect(MONGODB_URI, {
    dbName: MONGODB_DB_NAME,
  });

  const userSchema = new mongoose.Schema(
    {
      username: { type: String, required: true, unique: true, trim: true },
      passwordHash: { type: String, required: true },
      createdAt: { type: Number, required: true },
    },
    { versionKey: false }
  );

  const roomSchema = new mongoose.Schema(
    {
      roomId: { type: String, required: true, unique: true, trim: true },
      videoUrl: { type: String, required: true },
      playing: { type: Boolean, default: false },
      currentTime: { type: Number, default: 0 },
      updatedAt: { type: Number, required: true },
    },
    { versionKey: false }
  );

  User = mongoose.models.User || mongoose.model("User", userSchema);
  Room = mongoose.models.Room || mongoose.model("Room", roomSchema);

  await Promise.all([User.init(), Room.init()]);
}

function createToken(user) {
  return jwt.sign(
    {
      id: String(user._id),
      username: user.username,
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";

  if (!token) {
    return res.status(401).json({ error: "Authorization token is required." });
  }

  try {
    req.user = verifyToken(token);
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token." });
  }
}

function normalizeUsername(username) {
  return String(username || "").trim();
}

function normalizeRole(role) {
  const cleanRole = String(role || "").trim().toLowerCase();
  if (cleanRole === ROLE_VIEWER) {
    return ROLE_VIEWER;
  }
  if (cleanRole === ROLE_MODERATOR) {
    return ROLE_MODERATOR;
  }
  return ROLE_PARTICIPANT;
}

async function getOrCreateRoomState(roomId) {
  const existing = await Room.findOne({ roomId }).lean();
  if (existing) {
    return {
      roomId: existing.roomId,
      videoUrl: existing.videoUrl,
      playing: Boolean(existing.playing),
      currentTime: Number(existing.currentTime) || 0,
    };
  }

  const state = {
    roomId,
    videoUrl: DEFAULT_VIDEO_URL,
    playing: false,
    currentTime: 0,
  };

  await Room.create({
    roomId,
    videoUrl: state.videoUrl,
    playing: false,
    currentTime: 0,
    updatedAt: Date.now(),
  });

  return state;
}

async function updateRoomState(roomId, updates) {
  const current = await getOrCreateRoomState(roomId);
  const nextState = {
    ...current,
    ...updates,
  };

  await Room.findOneAndUpdate(
    { roomId },
    {
      videoUrl: nextState.videoUrl,
      playing: Boolean(nextState.playing),
      currentTime: Number(nextState.currentTime) || 0,
      updatedAt: Date.now(),
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return nextState;
}

function getRoomMap(roomId) {
  if (!roomParticipants.has(roomId)) {
    roomParticipants.set(roomId, new Map());
  }

  return roomParticipants.get(roomId);
}

function getParticipantList(roomId) {
  return Array.from(getRoomMap(roomId).values());
}

function emitParticipants(roomId, eventName) {
  io.to(roomId).emit(eventName, {
    participants: getParticipantList(roomId),
  });
}

function leaveCurrentRoom(socket, disconnecting = false) {
  const roomId = socket.data.roomId;
  if (!roomId) return;

  const participants = getRoomMap(roomId);
  const departing = participants.get(socket.id);
  if (!departing) {
    socket.data.roomId = null;
    return;
  }

  const wasHost = departing.role === ROLE_HOST;
  participants.delete(socket.id);

  if (!disconnecting) {
    socket.leave(roomId);
  }

  if (participants.size === 0) {
    roomParticipants.delete(roomId);
  } else if (wasHost) {
    const [nextHost] = participants.values();
    nextHost.role = ROLE_HOST;
    emitParticipants(roomId, "host_transferred");
  } else {
    emitParticipants(roomId, "user_left");
  }

  socket.data.roomId = null;
}

function getAuthorizedParticipant(socket, roomId) {
  if (!socket.data.user) {
    socket.emit("permission_error", { message: "Authentication required." });
    return null;
  }

  if (socket.data.roomId !== roomId) {
    socket.emit("permission_error", { message: "Join the room first." });
    return null;
  }

  const participant = getRoomMap(roomId).get(socket.id);
  if (!participant) {
    socket.emit("permission_error", { message: "Participant not found in room." });
    return null;
  }

  return participant;
}

function requireRole(socket, roomId, allowedRoles) {
  const participant = getAuthorizedParticipant(socket, roomId);
  if (!participant) return null;

  if (!allowedRoles.includes(participant.role)) {
    socket.emit("permission_error", { message: "Action not allowed." });
    return null;
  }

  return participant;
}

app.get("/", (_req, res) => {
  res.json({ status: "ok", service: "watch-party-server" });
});

app.post("/auth/register", async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password || "");

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required." });
  }

  if (password.length < 6) {
    return res.status(400).json({ error: "Password must be at least 6 characters." });
  }

  const existing = await User.findOne({ username }).select("_id").lean();
  if (existing) {
    return res.status(409).json({ error: "Username already exists." });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const createdUser = await User.create({
    username,
    passwordHash,
    createdAt: Date.now(),
  });

  res.status(201).json({
    user: {
      id: String(createdUser._id),
      username,
    },
  });
});

app.post("/auth/login", async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password || "");

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required." });
  }

  const user = await User.findOne({ username }).lean();

  if (!user) {
    return res.status(401).json({ error: "Invalid username or password." });
  }

  const isValid = await bcrypt.compare(password, user.passwordHash);
  if (!isValid) {
    return res.status(401).json({ error: "Invalid username or password." });
  }

  res.json({
    token: createToken(user),
    user: {
      id: String(user._id),
      username: user.username,
    },
  });
});

app.get("/auth/me", authMiddleware, async (req, res) => {
  if (!mongoose.isValidObjectId(req.user.id)) {
    return res.status(401).json({ error: "Invalid token payload." });
  }

  const user = await User.findById(req.user.id).lean();

  if (!user) {
    return res.status(404).json({ error: "User not found." });
  }

  res.json({
    user: {
      id: String(user._id),
      username: user.username,
      createdAt: user.createdAt,
    },
  });
});

io.on("connection", (socket) => {
  socket.data.roomId = null;
  socket.data.user = null;

  socket.on("join_room", async ({ roomId, username, token } = {}) => {
    const cleanRoomId = String(roomId || "").trim();
    if (!cleanRoomId) {
      socket.emit("permission_error", { message: "Room ID is required." });
      return;
    }

    try {
      const user = verifyToken(token || "");
      socket.data.user = user;

      const resolvedUsername = normalizeUsername(username) || user.username;

      leaveCurrentRoom(socket);
      socket.join(cleanRoomId);
      socket.data.roomId = cleanRoomId;

      const participants = getRoomMap(cleanRoomId);
      const role = participants.size === 0 ? ROLE_HOST : ROLE_PARTICIPANT;
      participants.set(socket.id, {
        id: socket.id,
        userId: user.id,
        username: resolvedUsername,
        role,
      });

      socket.emit("sync_state", await getOrCreateRoomState(cleanRoomId));
      emitParticipants(cleanRoomId, "user_joined");
    } catch {
      socket.emit("permission_error", { message: "Login required to join room." });
    }
  });

  socket.on("play", async ({ roomId } = {}) => {
    const participant = requireRole(socket, roomId, [...VIDEO_CONTROL_ROLES]);
    if (!participant) return;

    await updateRoomState(roomId, { playing: true });
    socket.to(roomId).emit("play", { by: participant.username });
  });

  socket.on("pause", async ({ roomId } = {}) => {
    const participant = requireRole(socket, roomId, [...VIDEO_CONTROL_ROLES]);
    if (!participant) return;

    await updateRoomState(roomId, { playing: false });
    socket.to(roomId).emit("pause", { by: participant.username });
  });

  socket.on("seek", async ({ roomId, time } = {}) => {
    const participant = requireRole(socket, roomId, [...VIDEO_CONTROL_ROLES]);
    if (!participant) return;

    const safeTime = Number(time) || 0;
    await updateRoomState(roomId, { currentTime: safeTime });
    socket.to(roomId).emit("seek", safeTime);
  });

  socket.on("change_video", async ({ roomId, videoUrl } = {}) => {
    const participant = requireRole(socket, roomId, [...VIDEO_CONTROL_ROLES]);
    if (!participant) return;

    const cleanUrl = String(videoUrl || "").trim();
    if (!cleanUrl) {
      socket.emit("permission_error", { message: "Video URL is required." });
      return;
    }

    await updateRoomState(roomId, {
      videoUrl: cleanUrl,
      playing: false,
      currentTime: 0,
    });
    io.to(roomId).emit("change_video", cleanUrl);
  });

  socket.on("chat_message", ({ roomId, text } = {}) => {
    const participant = getAuthorizedParticipant(socket, roomId);
    if (!participant) return;

    const message = String(text || "").trim();
    if (!message) return;

    io.to(roomId).emit("chat_message", {
      username: participant.username,
      text: message,
      ts: Date.now(),
    });
  });

  socket.on("reaction", ({ roomId, emoji } = {}) => {
    const participant = getAuthorizedParticipant(socket, roomId);
    if (!participant) return;

    const reaction = String(emoji || "").trim();
    if (!reaction) return;

    io.to(roomId).emit("reaction", {
      username: participant.username,
      emoji: reaction,
      ts: Date.now(),
    });
  });

  socket.on("assign_role", ({ roomId, userId, role } = {}) => {
    const actor = requireRole(socket, roomId, [ROLE_HOST]);
    if (!actor) return;

    const nextRole = normalizeRole(role);
    if (!ASSIGNABLE_ROLES.has(nextRole)) {
      socket.emit("permission_error", { message: "Unsupported role." });
      return;
    }

    const participants = getRoomMap(roomId);
    const target = participants.get(userId);
    if (!target) {
      socket.emit("permission_error", { message: "Participant not found." });
      return;
    }

    target.role = nextRole;
    emitParticipants(roomId, "role_assigned");
  });

  socket.on("remove_participant", ({ roomId, userId } = {}) => {
    const actor = requireRole(socket, roomId, [ROLE_HOST]);
    if (!actor) return;

    if (userId === socket.id) {
      socket.emit("permission_error", { message: "Host cannot remove themselves." });
      return;
    }

    const participants = getRoomMap(roomId);
    const target = participants.get(userId);
    if (!target) {
      socket.emit("permission_error", { message: "Participant not found." });
      return;
    }

    participants.delete(userId);
    io.to(userId).emit("kicked", { roomId });
    const targetSocket = io.sockets.sockets.get(userId);
    targetSocket?.leave(roomId);
    if (targetSocket) {
      targetSocket.data.roomId = null;
    }
    emitParticipants(roomId, "participant_removed");
  });

  socket.on("transfer_host", ({ roomId, userId } = {}) => {
    const actor = requireRole(socket, roomId, [ROLE_HOST]);
    if (!actor) return;

    const participants = getRoomMap(roomId);
    const target = participants.get(userId);
    if (!target) {
      socket.emit("permission_error", { message: "Participant not found." });
      return;
    }

    actor.role = ROLE_PARTICIPANT;
    target.role = ROLE_HOST;
    emitParticipants(roomId, "host_transferred");
  });

  socket.on("disconnect", () => {
    leaveCurrentRoom(socket, true);
  });
});

let activePort = PORT;
let retryCount = 0;

server.on("error", (error) => {
  if (error?.code === "EADDRINUSE" && retryCount < MAX_PORT_RETRIES) {
    retryCount += 1;
    activePort += 1;
    console.warn(
      `Port ${activePort - 1} is already in use. Retrying on port ${activePort}...`
    );
    server.listen(activePort);
    return;
  }

  if (error?.code === "EADDRINUSE") {
    console.error(
      `Could not find a free port after ${MAX_PORT_RETRIES} retries starting from ${PORT}.`
    );
    process.exit(1);
  }

  console.error("Failed to start server:", error);
  process.exit(1);
});

initializeDatabase()
  .then(() => {
    server.listen(activePort, () => {
      console.log(`Watch party server listening on http://localhost:${activePort}`);
      console.log(`Connected to MongoDB: ${MONGODB_DB_NAME}`);
    });
  })
  .catch((error) => {
    console.error("Failed to connect to MongoDB:", error);
    process.exit(1);
  });
