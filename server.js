const express = require("express");
const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = path.join(__dirname, "data.json");
const BACKUP_FILE = path.join(__dirname, "data.backup.json");
const MAX_TEXT = 500;

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.get(["/", "/index.html"], (req, res) => res.sendFile(path.join(__dirname, "index.html")));

function now() {
  return new Date().toISOString();
}

function id(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
}

function clean(value, fallback = "", max = MAX_TEXT) {
  const text = String(value ?? fallback).trim();
  return text.slice(0, max);
}

function seedData() {
  const createdAt = now();
  return {
    users: [
      { id: "u_seed_1", nickname: "세이지장인", status: "온라인", currentGame: "발로란트", micOn: true, lastSeen: createdAt },
      { id: "u_seed_2", nickname: "초코민트", status: "온라인", currentGame: "리그 오브 레전드", micOn: true, lastSeen: createdAt },
      { id: "u_seed_3", nickname: "해피힐러", status: "자리비움", currentGame: "오버워치 2", micOn: false, lastSeen: createdAt }
    ],
    sessions: [],
    posts: [
      {
        id: "p_seed_1",
        title: "발로란트 랭크 3명 구해요",
        ownerId: "u_seed_1",
        owner: "세이지장인",
        gender: "상관없음",
        age: "20대",
        game: "발로란트",
        time: "지금",
        people: "3명",
        mic: "사용",
        mode: "요청 승인",
        intro: "브리핑 가능한 분 환영합니다. 분위기는 편하게 가요.",
        roomId: "r_seed_1",
        createdAt
      },
      {
        id: "p_seed_2",
        title: "칼바람 즐겜 파티",
        ownerId: "u_seed_2",
        owner: "초코민트",
        gender: "상관없음",
        age: "상관없음",
        game: "리그 오브 레전드",
        time: "오늘 밤",
        people: "5명 이상",
        mic: "상관없음",
        mode: "자유 참가",
        intro: "승패보다 재미 위주입니다. 초보도 괜찮아요.",
        roomId: "r_seed_2",
        createdAt
      }
    ],
    requests: [],
    friends: [
      { id: "f_seed_1", fromUserId: "u_seed_1", toUserId: "u_seed_2", status: "accepted", createdAt },
      { id: "f_seed_2", fromUserId: "u_seed_1", toUserId: "u_seed_3", status: "accepted", createdAt }
    ],
    rooms: [
      { id: "r_seed_1", title: "발로란트 랭크 3명 구해요", ownerId: "u_seed_1", members: ["u_seed_1"], createdAt },
      { id: "r_seed_2", title: "칼바람 즐겜 파티", ownerId: "u_seed_2", members: ["u_seed_2"], createdAt }
    ],
    messages: [
      { id: "m_seed_1", scope: "board", targetId: "발로란트", userId: "u_seed_1", nickname: "세이지장인", text: "오늘 랭크 같이 하실 분 있나요?", createdAt },
      { id: "m_seed_2", scope: "room", targetId: "r_seed_1", userId: "u_seed_1", nickname: "세이지장인", text: "준비되면 바로 시작할게요.", createdAt }
    ]
  };
}

function normalizeData(data) {
  return {
    users: Array.isArray(data.users) ? data.users : [],
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
    posts: Array.isArray(data.posts) ? data.posts : [],
    requests: Array.isArray(data.requests) ? data.requests : [],
    friends: Array.isArray(data.friends) ? data.friends : [],
    rooms: Array.isArray(data.rooms) ? data.rooms : [],
    messages: Array.isArray(data.messages) ? data.messages : []
  };
}

function readData() {
  if (!fs.existsSync(DATA_FILE)) {
    writeData(seedData(), false);
  }

  try {
    return normalizeData(JSON.parse(fs.readFileSync(DATA_FILE, "utf8")));
  } catch (error) {
    if (fs.existsSync(BACKUP_FILE)) {
      return normalizeData(JSON.parse(fs.readFileSync(BACKUP_FILE, "utf8")));
    }
    return seedData();
  }
}

function writeData(data, makeBackup = true) {
  if (makeBackup && fs.existsSync(DATA_FILE)) {
    fs.copyFileSync(DATA_FILE, BACKUP_FILE);
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify(normalizeData(data), null, 2), "utf8");
}

function publicUser(user) {
  return user && {
    id: user.id,
    nickname: user.nickname,
    status: user.status,
    currentGame: user.currentGame,
    micOn: Boolean(user.micOn),
    lastSeen: user.lastSeen
  };
}

function broadcast(type, payload = {}) {
  const packet = JSON.stringify({ type, payload });
  for (const client of wss.clients) {
    if (client.readyState === client.OPEN) client.send(packet);
  }
}

function findUser(data, userId) {
  return data.users.find((user) => user.id === userId);
}

function auth(req, res, next) {
  const token = req.get("x-session-token");
  const data = readData();
  const session = data.sessions.find((item) => item.token === token);
  const user = session && findUser(data, session.userId);

  if (!user) {
    return res.status(401).json({ error: "로그인이 필요합니다." });
  }

  session.lastSeen = now();
  user.lastSeen = now();
  req.data = data;
  req.user = user;
  req.session = session;
  next();
}

function saveAndPush(data) {
  writeData(data);
  broadcast("state");
}

function canAccessChat(data, userId, scope, targetId) {
  if (scope === "board") return true;
  if (scope === "room") {
    return data.rooms.some(room => room.id === targetId && room.members.includes(userId));
  }
  if (scope === "dm") {
    return data.friends.some(friend => {
      const members = [friend.fromUserId, friend.toUserId];
      return members.includes(userId) && members.sort().join(":") === targetId;
    });
  }
  return false;
}

app.get("/api/health", (req, res) => {
  const data = readData();
  res.json({
    ok: true,
    users: data.users.length,
    posts: data.posts.length,
    rooms: data.rooms.length,
    messages: data.messages.length,
    time: now()
  });
});

app.post("/api/login", (req, res) => {
  const nickname = clean(req.body.nickname, "", 20);
  if (!nickname) return res.status(400).json({ error: "닉네임을 입력하세요." });

  const data = readData();
  let user = data.users.find((item) => item.nickname === nickname);

  if (!user) {
    user = {
      id: id("u"),
      nickname,
      status: "온라인",
      currentGame: "대기 중",
      micOn: true,
      lastSeen: now()
    };
    data.users.push(user);
  }

  user.status = "온라인";
  user.lastSeen = now();

  const token = crypto.randomBytes(24).toString("hex");
  data.sessions.push({ token, userId: user.id, createdAt: now(), lastSeen: now() });
  data.sessions = data.sessions.slice(-200);

  saveAndPush(data);
  res.json({ user: publicUser(user), sessionToken: token });
});

app.post("/api/logout", auth, (req, res) => {
  req.data.sessions = req.data.sessions.filter((session) => session.token !== req.session.token);
  req.user.status = "오프라인";
  saveAndPush(req.data);
  res.json({ ok: true });
});

app.get("/api/state", auth, (req, res) => {
  const data = req.data;
  const userId = req.user.id;
  const myRooms = data.rooms.filter((room) => room.members.includes(userId));

  res.json({
    me: publicUser(req.user),
    users: data.users.map(publicUser),
    posts: data.posts,
    requests: data.requests.filter((request) => request.ownerId === userId || request.fromUserId === userId),
    friends: data.friends.filter((friend) => friend.fromUserId === userId || friend.toUserId === userId),
    rooms: myRooms,
    messages: data.messages.filter(message =>
      canAccessChat(data, userId, message.scope, message.targetId)
    ).slice(-400)
  });
});

app.post("/api/profile", auth, (req, res) => {
  req.user.status = clean(req.body.status, req.user.status, 20);
  req.user.currentGame = clean(req.body.currentGame, req.user.currentGame, 30);
  req.user.micOn = Boolean(req.body.micOn);
  req.user.lastSeen = now();
  saveAndPush(req.data);
  res.json({ user: publicUser(req.user) });
});

app.post("/api/posts", auth, (req, res) => {
  const title = clean(req.body.title, "", 60);
  const intro = clean(req.body.intro, "", 300);
  if (!title || !intro) return res.status(400).json({ error: "방 제목과 한마디를 입력하세요." });

  const room = {
    id: id("r"),
    title,
    ownerId: req.user.id,
    members: [req.user.id],
    createdAt: now()
  };

  const post = {
    id: id("p"),
    title,
    ownerId: req.user.id,
    owner: req.user.nickname,
    gender: clean(req.body.gender, "상관없음", 20),
    age: clean(req.body.age, "상관없음", 20),
    game: clean(req.body.game, "발로란트", 30),
    time: clean(req.body.time, "지금", 20),
    people: clean(req.body.people, "2명", 20),
    mic: clean(req.body.mic, "상관없음", 20),
    mode: clean(req.body.mode, "요청 승인", 20),
    intro,
    roomId: room.id,
    createdAt: now()
  };

  req.data.rooms.unshift(room);
  req.data.posts.unshift(post);
  req.data.messages.push({
    id: id("m"),
    scope: "room",
    targetId: room.id,
    userId: "system",
    nickname: "시스템",
    text: `${req.user.nickname}님이 방을 만들었습니다.`,
    createdAt: now()
  });

  saveAndPush(req.data);
  res.json({ post, room });
});

app.delete("/api/posts/:postId", auth, (req, res) => {
  const post = req.data.posts.find((item) => item.id === req.params.postId);
  if (!post || post.ownerId !== req.user.id) return res.status(404).json({ error: "삭제할 모집 글을 찾을 수 없습니다." });

  req.data.posts = req.data.posts.filter((item) => item.id !== post.id);
  req.data.requests = req.data.requests.filter((item) => item.postId !== post.id);
  saveAndPush(req.data);
  res.json({ ok: true });
});

app.post("/api/requests", auth, (req, res) => {
  const post = req.data.posts.find((item) => item.id === req.body.postId);
  if (!post) return res.status(404).json({ error: "모집 글을 찾을 수 없습니다." });
  if (post.ownerId === req.user.id) return res.status(400).json({ error: "내 모집 글에는 신청할 수 없습니다." });

  const room = req.data.rooms.find((item) => item.id === post.roomId);
  if (post.mode === "자유 참가") {
    if (room && !room.members.includes(req.user.id)) room.members.push(req.user.id);
    req.data.messages.push({
      id: id("m"),
      scope: "room",
      targetId: post.roomId,
      userId: "system",
      nickname: "시스템",
      text: `${req.user.nickname}님이 참가했습니다.`,
      createdAt: now()
    });
    saveAndPush(req.data);
    return res.json({ joined: true, roomId: post.roomId });
  }

  const exists = req.data.requests.find((request) => request.postId === post.id && request.fromUserId === req.user.id && request.status === "pending");
  if (exists) return res.json({ request: exists });

  const request = {
    id: id("q"),
    postId: post.id,
    roomId: post.roomId,
    ownerId: post.ownerId,
    fromUserId: req.user.id,
    fromNickname: req.user.nickname,
    postTitle: post.title,
    message: clean(req.body.message, "같이 플레이하고 싶어요.", 200),
    status: "pending",
    createdAt: now()
  };

  req.data.requests.unshift(request);
  saveAndPush(req.data);
  res.json({ request });
});

app.post("/api/requests/:requestId/approve", auth, (req, res) => {
  const request = req.data.requests.find((item) => item.id === req.params.requestId);
  if (!request || request.ownerId !== req.user.id) return res.status(404).json({ error: "승인할 요청을 찾을 수 없습니다." });

  request.status = "approved";
  const room = req.data.rooms.find((item) => item.id === request.roomId);
  if (room && !room.members.includes(request.fromUserId)) room.members.push(request.fromUserId);

  req.data.messages.push({
    id: id("m"),
    scope: "room",
    targetId: request.roomId,
    userId: "system",
    nickname: "시스템",
    text: `${request.fromNickname}님이 방에 입장했습니다.`,
    createdAt: now()
  });

  saveAndPush(req.data);
  res.json({ request, room });
});

app.post("/api/friends", auth, (req, res) => {
  const nickname = clean(req.body.nickname, "", 20);
  const to = req.data.users.find((user) => user.nickname === nickname);
  if (!to || to.id === req.user.id) return res.status(404).json({ error: "친구를 찾을 수 없습니다." });

  let friendship = req.data.friends.find((friend) =>
    [friend.fromUserId, friend.toUserId].includes(req.user.id) &&
    [friend.fromUserId, friend.toUserId].includes(to.id)
  );

  if (!friendship) {
    friendship = { id: id("f"), fromUserId: req.user.id, toUserId: to.id, status: "accepted", createdAt: now() };
    req.data.friends.push(friendship);
  }

  saveAndPush(req.data);
  res.json({ friendship });
});

app.post("/api/rooms/:roomId", auth, (req, res) => {
  const room = req.data.rooms.find((item) => item.id === req.params.roomId);
  if (!room || room.ownerId !== req.user.id) return res.status(404).json({ error: "수정할 방을 찾을 수 없습니다." });

  room.title = clean(req.body.title, room.title, 60);
  const post = req.data.posts.find((item) => item.roomId === room.id);
  if (post) post.title = room.title;

  saveAndPush(req.data);
  res.json({ room });
});

app.post("/api/rooms/:roomId/leave", auth, (req, res) => {
  const room = req.data.rooms.find((item) => item.id === req.params.roomId);
  if (!room) return res.status(404).json({ error: "나갈 방을 찾을 수 없습니다." });

  room.members = room.members.filter((memberId) => memberId !== req.user.id);
  req.data.messages.push({
    id: id("m"),
    scope: "room",
    targetId: room.id,
    userId: "system",
    nickname: "시스템",
    text: `${req.user.nickname}님이 방을 나갔습니다.`,
    createdAt: now()
  });

  saveAndPush(req.data);
  res.json({ ok: true });
});

app.post("/api/messages", auth, (req, res) => {
  const text = clean(req.body.text, "", MAX_TEXT);
  const scope = clean(req.body.scope, "", 20);
  const targetId = clean(req.body.targetId, "", 80);
  if (!text || !scope || !targetId) return res.status(400).json({ error: "메시지를 입력하세요." });

  if (!canAccessChat(req.data, req.user.id, scope, targetId)) {
    return res.status(403).json({ error: "이 대화에 메시지를 보낼 수 없습니다." });
  }

  const message = {
    id: id("m"),
    scope,
    targetId,
    userId: req.user.id,
    nickname: req.user.nickname,
    text,
    createdAt: now()
  };

  req.data.messages.push(message);
  req.data.messages = req.data.messages.slice(-1000);
  saveAndPush(req.data);
  res.json({ message });
});

app.use((req, res) => {
  res.status(404).json({ error: "요청한 페이지나 API를 찾을 수 없습니다." });
});

wss.on("connection", (socket) => {
  socket.send(JSON.stringify({ type: "hello", payload: { time: now() } }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`GameMate running at http://127.0.0.1:${PORT}`);
});
