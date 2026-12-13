import { randomUUID } from "node:crypto";
import { createAdvancedProcessor } from "./advanced.js";
import { ModelError, ModelFormatError } from "../ai.js";
import {
  modelEvaluation,
  modelQuestion,
  modelReport,
  modelText,
} from "./validation.js";

const MAX_FORMAT_RETRIES = 2;

export function startAssessmentWorker(store, ai, options = {}) {
  const { db, transaction } = store;
  const {
    pollMs = 200,
    leaseMs = 30_000,
    heartbeatMs = Math.floor(leaseMs / 3),
    enabled = true,
  } = options;
  if (!(pollMs > 0 && heartbeatMs > 0 && leaseMs > heartbeatMs))
    throw new RangeError("Invalid assessment worker timing");

  const claim = db.prepare(`
    UPDATE assessment_jobs
    SET status = 'running', attempt = attempt + 1, lease_token = ?, lease_until = ?, error = NULL
    WHERE id = (SELECT j.id FROM assessment_jobs j JOIN assessments a ON a.current_job_id = j.id
      WHERE a.deleted_at IS NULL AND (j.status = 'queued' OR (j.status = 'running' AND j.lease_until <= ?))
      ORDER BY j.created_at, j.rowid LIMIT 1)
    RETURNING *
  `);
  const held =
    db.prepare(`SELECT 1 FROM assessment_jobs j JOIN assessments a ON a.current_job_id = j.id
    WHERE j.id = ? AND a.deleted_at IS NULL AND j.status = 'running' AND j.lease_token = ? AND j.lease_until > ?`);
  const renew = db.prepare(`UPDATE assessment_jobs SET lease_until = ?
    WHERE id = ? AND status = 'running' AND lease_token = ? AND lease_until > ?`);
  const checkpoint =
    db.prepare(`UPDATE assessment_jobs SET status = ?, error = ?, lease_token = NULL, lease_until = NULL
    WHERE id = ?`);
  const requeueFormat = db.prepare(`UPDATE assessment_jobs
    SET status = 'queued', error = NULL, lease_token = NULL, lease_until = NULL,
      format_retries = format_retries + 1, format_error = ? WHERE id = ?`);
  const bump = db.prepare(
    "UPDATE assessments SET revision = revision + 1 WHERE id = ?",
  );
  const drafts = new Map();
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
          "测评任务暂时无法" + operation + "租约，下次轮询将继续尝试。",
        );
        leaseErrors.add(operation);
      }
      return null;
    }
  }

  async function callModel(method, input) {
    if (typeof ai[method] !== "function")
      throw new ModelError("模型服务尚未配置，配置完成后可重试。");
    return ai[method](input);
  }

  function advance(row, course, point, commandId) {
    const next =
      course.points[
        course.points.findIndex((item) => item.id === point.id) + 1
      ];
    db.prepare(
      `UPDATE assessments SET status = ?, current_point_id = ?, hint_level = 0, answer_count = 0,
      end_reason = ? WHERE id = ?`,
    ).run(
      next ? "active" : "finishing",
      next?.id ?? null,
      next ? null : "completed",
      row.id,
    );
    store.enqueue(row.id, next ? "question" : "report", commandId);
  }

  const prepareAdvanced = createAdvancedProcessor(store, ai, {
    checkpoint(job, save) {
      return transaction(() => {
        if (!held.get(job.id, job.lease_token, Date.now())) return;
        const result = save();
        bump.run(job.assessment_id);
        return result;
      });
    },
    publish(job, pointId, kind, delta) {
      if (!delta || job.format_retries > 0 || !held.get(job.id, job.lease_token, Date.now())) return;
      const previous = drafts.get(job.id);
      const text = (previous?.text ?? "") + delta;
      if (text.length > 2000) throw new ModelFormatError("导师回复超过长度限制，可以重试。");
      drafts.set(job.id, { id: job.id, attempt: job.attempt, pointId, kind, text });
    },
    advance,
  });

  async function prepare(job, row, context) {
    const mastery = store.advanced.read(row.id);
    if (mastery) return prepareAdvanced(job, row, context, mastery);
    if (job.kind === "report") {
      const reportContext = {
        ...context,
        evaluationEvents: store.evaluationEvents(row.id),
      };
      const report = modelReport(
        await callModel("report", reportContext),
        row,
        reportContext,
      );
      return () => {
        db.prepare(
          "INSERT INTO assessment_reports (assessment_id, report_json) VALUES (?, ?)",
        ).run(row.id, JSON.stringify(report));
        db.prepare(
          "UPDATE assessments SET status = 'completed' WHERE id = ?",
        ).run(row.id);
      };
    }

    const { course, turns, evaluations } = context;
    const point = course.points.find(
      (item) => item.id === row.current_point_id,
    );
    const pointTurns = turns.filter((turn) => turn.pointId === point.id);
    const evaluation = evaluations.find((item) => item.pointId === point.id);
    if (job.kind === "question") {
      const raw = await callModel("question", {
        course,
        point,
        turns: pointTurns,
        evaluation,
      });
      const question = modelQuestion(raw?.question);
      return () =>
        store.appendTurn(
          row.id,
          point.id,
          "assistant",
          "question",
          question,
          row.hint_level,
        );
    }

    const command = store.readCommand.get(job.command_id);
    const { action } = command;
    const learnerTurn = pointTurns.find(
      (turn) => turn.id === command.learner_turn_id,
    );
    const givesHint =
      action === "hint" ||
      (action === "unknown" && row.hint_level < 2 && row.answer_count < 3);
    const hintLevel = row.hint_level + Number(givesHint);
    const raw = await callModel("evaluate", {
      course,
      point,
      turns: pointTurns,
      answer: learnerTurn?.content ?? "",
      hintLevel,
      action,
    });
    const hint = givesHint ? modelText(raw?.hint, "提示", 500) : null;

    function saveHint() {
      db.prepare("UPDATE assessments SET hint_level = ? WHERE id = ?").run(
        hintLevel,
        row.id,
      );
      store.appendTurn(row.id, point.id, "assistant", "hint", hint, hintLevel);
    }

    if (action === "hint") return saveHint;
    const result = modelEvaluation(raw, point, pointTurns, action, hintLevel);
    const done =
      row.answer_count === 3 ||
      ["independent", "assisted"].includes(result.judgment);
    const followUp =
      done || (action === "unknown" && givesHint)
        ? null
        : modelQuestion(raw.nextQuestion);
    return () => {
      store.saveEvaluation(row.id, result, learnerTurn);
      store.appendTurn(
        row.id,
        point.id,
        "assistant",
        "feedback",
        result.comment,
        row.hint_level,
      );
      if (givesHint) saveHint();
      if (followUp)
        store.appendTurn(
          row.id,
          point.id,
          "assistant",
          "question",
          followUp,
          hintLevel,
        );
      if (done) advance(row, course, point, command.id);
    };
  }

  function fenced(job, status, error, save) {
    transaction(() => {
      if (!held.get(job.id, job.lease_token, Date.now())) return;
      if (status === "queued") requeueFormat.run(error, job.id);
      else checkpoint.run(status, error, job.id);
      save?.();
      bump.run(job.assessment_id);
    });
  }

  async function process(job) {
    const heartbeat = setInterval(() => {
      const now = Date.now();
      tryLease("续期", () =>
        renew.run(now + leaseMs, job.id, job.lease_token, now),
      );
    }, heartbeatMs);
    heartbeat.unref();
    try {
      const owner = store.readAssessment.get(job.assessment_id).owner_id;
      const row = store.readState.get(job.assessment_id, owner);
      if (!held.get(job.id, job.lease_token, Date.now())) return;
      const save = await prepare(job, row, store.context(row));
      fenced(job, "completed", null, save);
    } catch (error) {
      const message =
        error instanceof ModelError
          ? error.message
          : "测评处理失败，可以重试。";
      const autoRetry = error instanceof ModelFormatError &&
        job.format_retries < MAX_FORMAT_RETRIES && store.advanced.read(job.assessment_id);
      fenced(job, autoRetry ? "queued" : "failed", message);
    } finally {
      clearInterval(heartbeat);
      drafts.delete(job.id);
    }
  }

  function wake() {
    if (closed || active || !enabled) return;
    const now = Date.now();
    const job = tryLease("领取", () =>
      claim.get(randomUUID(), now + leaseMs, now),
    );
    if (job) {
      active = process(job)
        .catch(() => {
          // If the failure cannot be recorded, the next worker can reclaim the expired lease.
          console.error("测评任务暂时无法写入数据库。");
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
    getDraft: (id) => drafts.get(id),
    async stop() {
      closed = true;
      if (poll) clearInterval(poll);
      await active;
    },
  };
}
