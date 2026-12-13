import { randomUUID } from "node:crypto";
import {
  validateOutline,
  validatePoint,
  ValidationError,
} from "../shared/course.js";
import { ModelError } from "./ai.js";

export function serializeJob(row) {
  return {
    id: row.id,
    topicId: row.topic_id,
    versionId: row.version_id,
    status: row.status,
    stage: row.stage,
    completedCount: row.completed_count,
    totalCount: row.total_count,
    attempt: row.attempt,
    error: row.error,
  };
}

function message(error) {
  if (error instanceof ModelError) return error.message;
  if (error instanceof ValidationError)
    return "模型输出格式无效：" + error.message;
  return "模型生成过程中发生错误，可以重试。";
}

export function startGenerationWorker(store, ai, options = {}) {
  const { db } = store;
  const {
    pollMs = 200,
    leaseMs = 30_000,
    heartbeatMs = Math.floor(leaseMs / 3),
    enabled = true,
  } = options;
  if (!(pollMs > 0 && heartbeatMs > 0 && leaseMs > heartbeatMs))
    throw new RangeError("Invalid generation worker timing");
  const claim = db.prepare(`
    UPDATE generation_jobs
    SET status = 'running', attempt = attempt + 1, lease_token = ?, lease_until = ?, error = NULL
    WHERE id = (
      SELECT j.id FROM generation_jobs j JOIN topics t ON t.id = j.topic_id
      WHERE t.deleted_at IS NULL AND (j.status = 'queued' OR (j.status = 'running' AND j.lease_until <= ?))
      ORDER BY j.created_at, j.id LIMIT 1
    )
    RETURNING *
  `);
  const held =
    db.prepare(`SELECT 1 FROM generation_jobs j JOIN topics t ON t.id = j.topic_id
    WHERE j.id = ? AND j.status = 'running' AND j.lease_token = ? AND j.lease_until > ? AND t.deleted_at IS NULL`);
  const renew = db.prepare(`UPDATE generation_jobs SET lease_until = ?
    WHERE id = ? AND status = 'running' AND lease_token = ? AND lease_until > ?
      AND EXISTS (SELECT 1 FROM topics WHERE id = topic_id AND deleted_at IS NULL)`);
  const readTopic = db.prepare(
    "SELECT title, audience, requirements FROM topics WHERE id = ?",
  );
  const readVersion = db.prepare(
    "SELECT outline_json FROM course_versions WHERE id = ?",
  );
  const readPoints = db.prepare(
    "SELECT point_id, point_json FROM point_checkpoints WHERE version_id = ?",
  );
  let active = null;
  let closed = false;
  const leaseErrors = new Set();

  function tryLease(operation, run) {
    try {
      const result = run();
      leaseErrors.delete(operation);
      return result;
    } catch {
      if (!leaseErrors.has(operation)) {
        console.error(
          "课程任务暂时无法" + operation + "租约，下次轮询将继续尝试。",
        );
        leaseErrors.add(operation);
      }
      return null;
    }
  }

  function fenced(job, save) {
    return store.transaction(() => {
      if (!held.get(job.id, job.lease_token, Date.now())) return false;
      save();
      return true;
    });
  }

  async function generate(job) {
    const heartbeat = setInterval(() => {
      const now = Date.now();
      tryLease("续期", () =>
        renew.run(now + leaseMs, job.id, job.lease_token, now),
      );
    }, heartbeatMs);
    heartbeat.unref();
    try {
      if (typeof ai.outline !== "function" || typeof ai.point !== "function") {
        throw new ModelError("模型服务尚未配置，配置完成后可重试。");
      }
      const topic = readTopic.get(job.topic_id);
      const version = readVersion.get(job.version_id);
      let outline;
      if (version.outline_json) outline = JSON.parse(version.outline_json);
      else {
        outline = validateOutline(await ai.outline(topic));
        if (
          !fenced(job, () => {
            db.prepare(
              "UPDATE course_versions SET outline_json = ? WHERE id = ?",
            ).run(JSON.stringify(outline), job.version_id);
            db.prepare(
              "UPDATE generation_jobs SET stage = 'generating_points', total_count = ? WHERE id = ?",
            ).run(outline.points.length, job.id);
          })
        )
          return;
      }

      const points = new Map(
        readPoints
          .all(job.version_id)
          .map((row) => [row.point_id, JSON.parse(row.point_json)]),
      );
      for (const point of outline.points) {
        if (points.has(point.id)) continue;
        if (!held.get(job.id, job.lease_token, Date.now())) return;
        const content = validatePoint(
          await ai.point({ topic, outline, point }),
          point,
        );
        if (
          !fenced(job, () => {
            db.prepare(
              "INSERT INTO point_checkpoints (version_id, point_id, point_json) VALUES (?, ?, ?)",
            ).run(job.version_id, point.id, JSON.stringify(content));
            db.prepare(
              "UPDATE generation_jobs SET completed_count = completed_count + 1 WHERE id = ?",
            ).run(job.id);
          })
        )
          return;
        points.set(point.id, content);
      }

      if (
        !fenced(job, () => {
          db.prepare(
            "UPDATE generation_jobs SET stage = 'validating' WHERE id = ?",
          ).run(job.id);
        })
      )
        return;
      const course = {
        ...outline,
        id: job.version_id,
        topicId: job.topic_id,
        version: 1,
        points: outline.points.map((point) =>
          validatePoint(points.get(point.id), point),
        ),
      };
      fenced(job, () => {
        db.prepare(
          "UPDATE course_versions SET course_json = ? WHERE id = ?",
        ).run(JSON.stringify(course), job.version_id);
        db.prepare(
          `UPDATE generation_jobs SET status = 'completed', stage = 'completed', lease_token = NULL,
          lease_until = NULL WHERE id = ?`,
        ).run(job.id);
      });
    } catch (error) {
      fenced(job, () =>
        db
          .prepare(
            `UPDATE generation_jobs SET status = 'failed', error = ?, lease_token = NULL,
        lease_until = NULL WHERE id = ?`,
          )
          .run(message(error), job.id),
      );
    } finally {
      clearInterval(heartbeat);
    }
  }

  function wake() {
    if (closed || active || !enabled) return;
    const now = Date.now();
    const job = tryLease("领取", () =>
      claim.get(randomUUID(), now + leaseMs, now),
    );
    if (job) {
      active = generate(job)
        .catch(() => {
          // The lease will expire if a database error prevents recording the failure.
          console.error("课程任务暂时无法写入数据库。");
        })
        .finally(() => {
          active = null;
          queueMicrotask(wake);
        });
    }
  }

  const poll = enabled ? setInterval(wake, pollMs) : null;
  poll?.unref();
  return {
    wake,
    async stop() {
      closed = true;
      if (poll) clearInterval(poll);
      await active;
    },
  };
}
