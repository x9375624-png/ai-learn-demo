import { randomUUID } from "node:crypto";
import { field, HttpError } from "./http.js";
import { serializeJob } from "./jobs.js";
import { ModelError } from "./ai.js";
import { maxAnswerLength, maxHistoryTurns, maxQuestionLength } from "../shared/learning-chat.js";

const topicQuery = `SELECT t.*, j.id AS job_id, j.status, j.version_id, c.course_json
  FROM topics t JOIN generation_jobs j ON j.topic_id = t.id JOIN course_versions c ON c.id = j.version_id`;

function pagination({ limit, cursor }) {
  if (limit === undefined && cursor === undefined) return { size: -1 };
  const invalid = () => new HttpError(400, "分页参数无效。");
  if (typeof limit !== "string" || !/^(?:[1-9]\d?|100)$/.test(limit)) throw invalid();
  const size = Number(limit);
  if (cursor === undefined) return { size };
  if (typeof cursor !== "string" || cursor.length > 512 || !/^[\w-]+$/.test(cursor)) throw invalid();
  let key;
  try {
    key = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw invalid();
  }
  if (!Array.isArray(key) || key.length !== 2 || key.some(v => typeof v !== "string" || !v)) throw invalid();
  return { size, key };
}

function serializeTopic(row, course) {
  return {
    id: row.id,
    title: row.title,
    audience: row.audience,
    requirements: row.requirements,
    status: row.status,
    creatorId: row.creator_id,
    versionId: row.version_id,
    createdAt: row.created_at,
    overview: course?.overview ?? row.overview ?? null,
    pointCount: course?.points.length ?? row.point_count ?? 0,
    estimatedMinutes: course?.estimatedMinutes ?? row.estimated_minutes ?? 0,
    jobId: row.job_id,
  };
}

function canManage(user, creatorId) {
  return user.role === "admin" || creatorId === user.id;
}

const missing = () => new HttpError(404, "找不到对应内容。");
const denied = () => new HttpError(403, "没有权限执行此操作。");

export function addTopics(router, store, worker, ai) {
  const { db } = store;
  const activeTopic = db.prepare(
    topicQuery + " WHERE t.id = ? AND t.team_id = ? AND t.deleted_at IS NULL",
  );
  const activeList = db.prepare(`
    SELECT t.id, t.title, t.audience, t.requirements, t.creator_id, t.created_at,
      j.id AS job_id, j.status, j.version_id, s.overview, s.point_count, s.estimated_minutes
    FROM topics t JOIN generation_jobs j ON j.topic_id = t.id
    LEFT JOIN course_summaries s ON s.version_id = j.version_id
    WHERE t.team_id = ? AND t.deleted_at IS NULL
      AND (? IS NULL OR t.created_at < ? OR (t.created_at = ? AND t.id > ?))
      AND (instr(lower(t.title), lower(?)) > 0 OR instr(lower(t.audience), lower(?)) > 0
        OR instr(lower(t.requirements), lower(?)) > 0)
    ORDER BY t.created_at DESC, t.id LIMIT ?`);
  const existing = db.prepare(
    topicQuery + " WHERE t.creator_id = ? AND t.client_request_id = ?",
  );
  const versionRecord =
    db.prepare(`SELECT c.course_json, t.id AS topic_id, t.deleted_at FROM course_versions c
    JOIN topics t ON t.id = c.topic_id WHERE c.id = ? AND t.team_id = ? AND c.course_json IS NOT NULL`);
  const progress = db.prepare(
    "SELECT point_id FROM reading_progress WHERE user_id = ? AND version_id = ?",
  );
  const jobForUser =
    db.prepare(`SELECT j.*, t.creator_id FROM generation_jobs j JOIN topics t ON t.id = j.topic_id
    WHERE j.id = ? AND t.team_id = ? AND t.deleted_at IS NULL`);

  function getVersion(user, versionId, { allowDeletedHistory = true } = {}) {
    const record = versionRecord.get(versionId, user.teamId);
    if (!record) throw missing();
    if (
      record.deleted_at &&
      (!allowDeletedHistory ||
        !(
          progress.get(user.id, versionId) ||
          store.hasPrivateVersionHistory?.(user.id, versionId)
        ))
    ) {
      throw missing();
    }
    return { topicId: record.topic_id, course: JSON.parse(record.course_json) };
  }
  store.getVersion = getVersion;

  router.get("/topics", (req, res) => {
    const raw = req.query.query;
    if (raw !== undefined && (typeof raw !== "string" || raw.length > 160))
      throw new HttpError(400, "检索词过长或格式无效。");
    const query = raw?.trim() ?? "";
    const { size, key } = pagination(req.query);
    const [date, id] = key ?? [null, null];
    const rows = activeList.all(req.user.teamId, date, date, date, id, query, query, query,
      size === -1 ? -1 : size + 1);
    const more = size !== -1 && rows.length > size;
    if (more) rows.pop();
    const result = { topics: rows.map(row => serializeTopic(row)) };
    if (size !== -1) {
      const last = rows.at(-1);
      result.nextCursor = more
        ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString("base64url") : null;
    }
    res.json(result);
  });

  router.post("/topics", (req, res) => {
    const title = field(req.body?.title, "主题", { max: 160 });
    const audience = field(req.body?.audience, "受众", { max: 500 });
    const requirements = field(
      req.body?.requirements === undefined ? "" : req.body.requirements,
      "学习要求",
      { min: 0, max: 2000 },
    );
    const clientRequestId = field(req.body?.clientRequestId, "请求 ID", {
      max: 128,
    });
    const { user } = req;
    const result = store.transaction(() => {
      const duplicate = existing.get(user.id, clientRequestId);
      if (duplicate) return { topicId: duplicate.id, jobId: duplicate.job_id };
      const topicId = randomUUID(),
        versionId = randomUUID(),
        jobId = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO topics (id, team_id, creator_id, client_request_id, title, audience, requirements, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        topicId,
        user.teamId,
        user.id,
        clientRequestId,
        title,
        audience,
        requirements,
        now,
      );
      db.prepare(
        "INSERT INTO course_versions (id, topic_id) VALUES (?, ?)",
      ).run(versionId, topicId);
      db.prepare(
        "INSERT INTO generation_jobs (id, topic_id, version_id, created_at) VALUES (?, ?, ?, ?)",
      ).run(jobId, topicId, versionId, now);
      return { topicId, jobId };
    });
    res.status(202).json(result);
    queueMicrotask(worker.wake);
  });

  router.get("/topics/:id", (req, res) => {
    const row = activeTopic.get(req.params.id, req.user.teamId);
    if (!row) throw missing();
    const course = row.course_json ? JSON.parse(row.course_json) : null;
    res.json({
      topic: serializeTopic(row, course),
      course,
      canDelete: canManage(req.user, row.creator_id),
      readingPointId:
        progress.get(req.user.id, row.version_id)?.point_id ?? null,
    });
  });

  router.get("/topics/:id/versions/:versionId", (req, res) => {
    const { topicId, course } = getVersion(req.user, req.params.versionId);
    if (topicId !== req.params.id) throw missing();
    res.json({
      course,
      canAssess: Boolean(activeTopic.get(topicId, req.user.teamId)),
    });
  });

  router.post("/topics/:id/versions/:versionId/learning-chat", async (req, res) => {
    const { topicId, course } = getVersion(req.user, req.params.versionId);
    if (topicId !== req.params.id) throw missing();
    const pointId = field(req.body?.pointId, "知识点 ID", { max: 60 });
    const point = course.points.find((item) => item.id === pointId);
    if (!point) throw new HttpError(400, "该知识点不属于此课程。");
    const question = field(req.body?.question, "问题", { max: maxQuestionLength });
    const history = req.body?.history ?? [];
    if (!Array.isArray(history) || history.length > maxHistoryTurns)
      throw new HttpError(400, "对话上下文格式无效。");
    const recentTurns = history.map((turn) => ({
      question: field(turn?.question, "历史问题", { max: maxQuestionLength }),
      answer: field(turn?.answer, "历史回答", { max: maxAnswerLength }),
    }));
    if (typeof ai.explain !== "function")
      throw new HttpError(503, "AI 答疑服务尚未配置。");
    const { title, targetLevel, explanation, usage, keyPoints } = point;
    let result;
    try {
      result = await ai.explain({
        point: { title, targetLevel, explanation, usage, keyPoints },
        question,
        history: recentTurns,
      });
    } catch (error) {
      if (error instanceof ModelError) throw new HttpError(502, error.message);
      throw error;
    }
    const answer = typeof result?.answer === "string" ? result.answer.trim() : "";
    if (!answer || answer.length > maxAnswerLength)
      throw new HttpError(502, "AI 未返回有效的回答，请重试。");
    res.json({ answer });
  });

  router.delete("/topics/:id", (req, res) => {
    store.transaction(() => {
      const row = activeTopic.get(req.params.id, req.user.teamId);
      if (!row) throw missing();
      if (!canManage(req.user, row.creator_id)) throw denied();
      db.prepare("UPDATE topics SET deleted_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        row.id,
      );
      db.prepare(
        `UPDATE generation_jobs SET status = 'failed', lease_token = NULL, lease_until = NULL, error = ?
        WHERE id = ? AND status IN ('running','queued')`,
      ).run("主题已删除。", row.job_id);
    });
    res.json({ ok: true });
  });

  router.get("/jobs/:id", (req, res) => {
    const row = jobForUser.get(req.params.id, req.user.teamId);
    if (!row) throw missing();
    res.json({
      job: {
        ...serializeJob(row),
        canRetry: canManage(req.user, row.creator_id),
      },
    });
  });

  router.post("/jobs/:id/retry", (req, res) => {
    const job = store.transaction(() => {
      const row = jobForUser.get(req.params.id, req.user.teamId);
      if (!row) throw missing();
      if (!canManage(req.user, row.creator_id)) throw denied();
      if (row.status === "failed") {
        db.prepare(
          "UPDATE generation_jobs SET status = 'queued', error = NULL WHERE id = ?",
        ).run(row.id);
        row.status = "queued";
        row.error = null;
      }
      return serializeJob(row);
    });
    res.json({ job });
    queueMicrotask(worker.wake);
  });

  router.put("/reading-progress/:versionId", (req, res) => {
    const pointId = field(req.body?.pointId, "知识点 ID", { max: 60 });
    store.transaction(() => {
      const { course } = getVersion(req.user, req.params.versionId);
      if (!course.points.some((point) => point.id === pointId))
        throw new HttpError(400, "该知识点不属于此课程。");
      db.prepare(
        `INSERT INTO reading_progress (user_id, version_id, point_id) VALUES (?, ?, ?)
        ON CONFLICT(user_id, version_id) DO UPDATE SET point_id = excluded.point_id`,
      ).run(req.user.id, course.id, pointId);
    });
    res.json({ ok: true });
  });
}
