import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { field, HttpError } from "./http.js";

const derive = promisify(scrypt);

export const sessionCookieName = "ai_learn_optimized_session";
const sessionMs = 7 * 24 * 60 * 60 * 1000;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function rawToken(req, cookieName) {
  const token = req.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  return /^[a-f0-9]{64}$/.test(token ?? "") ? token : null;
}

function mobileToken(req) {
  return /^Bearer (mobile_[a-f0-9]{64})$/i.exec(req.get("Authorization") ?? "")?.[1] ?? null;
}

function canUseMobileSession(req) {
  if (req.method === "GET") {
    return req.path === "/me" || /^\/topics(?:\/[^/]+)?$/.test(req.path);
  }
  return req.method === "PUT" && /^\/reading-progress\/[^/]+$/.test(req.path);
}

export function addAuth(router, store, { secure = false, cookieName = sessionCookieName } = {}) {
  const { db } = store;
  const cookie = { path: "/", httpOnly: true, sameSite: "strict", secure };
  const userColumns = "u.id, u.username, u.team_id AS teamId, u.role";
  const byName = db.prepare(
    `SELECT ${userColumns}, u.password_hash AS passwordHash FROM users u WHERE username = ?`,
  );
  const byToken =
    db.prepare(`SELECT ${userColumns} FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE token_hash = ? AND expires_at > ?`);
  const removeToken = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
  const createToken = db.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
  );
  const expire = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");
  const dummySalt = randomBytes(16).toString("hex");

  function issueSession(user, { oldToken, prefix = "" } = {}) {
    const token = prefix + randomBytes(32).toString("hex");
    const now = Date.now();
    store.transaction(() => {
      if (oldToken) removeToken.run(sha256(oldToken));
      expire.run(now);
      createToken.run(sha256(token), user.id, now + sessionMs);
    });
    return token;
  }

  function startWebSession(req, res, user) {
    const token = issueSession(user, { oldToken: rawToken(req, cookieName) });
    res.cookie(cookieName, token, { ...cookie, maxAge: sessionMs });
    res.json({ user });
  }

  router.post("/auth/register", async (req, res) => {
    const username = field(req.body?.username, "用户名", { max: 64 });
    const password = field(req.body?.password, "口令", {
      min: 8,
      max: 256,
      trim: false,
    });
    const teamCode = field(req.body?.teamCode, "团队口令", {
      min: 12,
      max: 256,
      trim: false,
    });
    const salt = randomBytes(16).toString("hex");
    const [passwordHash, teamHash] = await Promise.all([
      derive(password, salt, 64),
      derive(teamCode, "ai-learn/team-code/v1", 64),
    ]);
    const user = store.transaction(() => {
      if (byName.get(username)) throw new HttpError(409, "用户名已被使用。");
      const codeHash = teamHash.toString("hex");
      const team = db
        .prepare("SELECT id FROM teams WHERE code_hash = ?")
        .get(codeHash);
      const teamId = team?.id ?? randomUUID();
      const role = team ? "member" : "admin";
      if (!team)
        db.prepare("INSERT INTO teams (id, code_hash) VALUES (?, ?)").run(
          teamId,
          codeHash,
        );
      const id = randomUUID();
      db.prepare(
        "INSERT INTO users (id, username, password_hash, team_id, role) VALUES (?, ?, ?, ?, ?)",
      ).run(
        id,
        username,
        salt + ":" + passwordHash.toString("hex"),
        teamId,
        role,
      );
      return { id, username, teamId, role };
    });
    startWebSession(req, res, user);
  });

  async function authenticate(req) {
    const username = field(req.body?.username, "用户名", { max: 64 });
    const password = field(req.body?.password, "口令", {
      max: 256,
      trim: false,
    });
    const row = byName.get(username);
    const [salt, expected] = row?.passwordHash.split(":") ?? [
      dummySalt,
      "00".repeat(64),
    ];
    const actual = await derive(password, salt, 64);
    if (!timingSafeEqual(actual, Buffer.from(expected, "hex")) || !row) {
      throw new HttpError(401, "用户名或口令不正确。");
    }
    const { passwordHash, ...user } = row;
    return user;
  }

  router.post("/auth/login", async (req, res) => {
    startWebSession(req, res, await authenticate(req));
  });

  router.post("/mobile/auth/login", async (req, res) => {
    const user = await authenticate(req);
    res.json({ user, token: issueSession(user, { prefix: "mobile_" }) });
  });

  router.post("/mobile/auth/logout", (req, res) => {
    const token = mobileToken(req);
    if (!token) throw new HttpError(401, "请先登录。");
    removeToken.run(sha256(token));
    res.json({ ok: true });
  });

  router.post("/auth/logout", (req, res) => {
    const token = rawToken(req, cookieName);
    if (token) removeToken.run(sha256(token));
    res.clearCookie(cookieName, cookie).json({ ok: true });
  });

  router.use((req, res, next) => {
    const mobile = req.get("Authorization") !== undefined;
    const token = mobile ? mobileToken(req) : rawToken(req, cookieName);
    req.user = token && byToken.get(sha256(token), Date.now());
    if (!req.user) return next(new HttpError(401, "请先登录。"));
    if (mobile && !canUseMobileSession(req)) {
      return next(new HttpError(403, "移动会话只能访问课程阅读。"));
    }
    req.isSessionCurrent = () => byToken.get(sha256(token), Date.now())?.id === req.user.id;
    res.set("X-AI-Learn-User", req.user.id);
    const principal = req.get("X-AI-Learn-Principal");
    if (principal && principal !== req.user.id)
      return next(new HttpError(409, "账号已切换，请重新读取当前会话。"));
    next();
  });
  router.get("/me", (req, res) => res.json({ user: req.user }));
}

