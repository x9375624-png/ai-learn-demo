import { filters, hintCount, retestQueue } from "../../shared/retest.js";
import { randomUUID } from "node:crypto";
import { field, HttpError } from "../http.js";
import { syncKey } from "./store.js";
import { assessmentStream } from "./stream.js";

const missing = () => new HttpError(404, "找不到对应测评。");
const conflict = (message) => new HttpError(409, message);

export function addAssessmentRoutes(router, courseStore, store, worker, { legacyAssessments }) {
  const { db, transaction } = store;
  const streams = new Set();
  courseStore.hasPrivateVersionHistory = (userId, versionId) =>
    Boolean(store.versionHistory.get(userId, versionId));

  function owned(req) {
    const row = store.owned.get(req.params.id, req.user.id);
    if (!row) throw missing();
    return row;
  }

  function send(res, assessment, status = 200) {
    res.status(status).json({ assessment });
    if (assessment.processing) queueMicrotask(worker.wake);
  }

  router.get("/assessments", (req, res) => {
    res.json({ assessments: store.history.all(req.user.id) });
  });

  router.delete('/assessments/:id', (req, res) => {
    transaction(() => {
      // Include the tombstone so a repeated owner request is safe and idempotent.
      const row = db.prepare('SELECT id FROM assessments WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
      if (!row) throw missing();
      db.prepare('UPDATE assessments SET deleted_at = ?, revision = revision + 1 WHERE id = ? AND deleted_at IS NULL')
        .run(new Date().toISOString(), row.id);
      // Revoke leases: an already-sent provider request may finish, but cannot commit.
      db.prepare("UPDATE assessment_jobs SET status = 'failed', error = NULL, lease_token = NULL, lease_until = NULL WHERE assessment_id = ? AND status != 'completed'")
        .run(row.id);
    });
    res.json({ deleted: true });
  });

  function readSource(link, userId, versionId) {
    const source = store.owned.get(link.assessmentId, userId);
    if (!source) throw missing();
    const saved = store.reportWithJob.get(source.id, userId);
    const report = saved.report_json && JSON.parse(saved.report_json);
    if (source.status !== "completed" || source.version_id !== versionId ||
        report?.assessmentId !== source.id || report.courseVersionId !== versionId ||
        report.id !== link.reportId || report.statistics?.id !== link.reportId)
      throw conflict("原报告尚未完成或与课程版本不匹配。");
    const session = store.state(source.id, userId);
    if (link.filters) {
      const ids = retestQueue(report.statistics, session, link.filters).map(item => item.pointId);
      if (!same(ids, link.pointIds)) throw new HttpError(400, "复测队列与原报告筛选结果不一致。");
    }
    return (link.pointIds ?? [link.pointId]).map(id => {
      const point = report.statistics.pointResults.find(item => item.pointId === id);
      const turns = session.turns.filter(turn => turn.role === "learner" &&
        turn.pointId === id && point?.evidenceTurnIds.includes(turn.id));
      if (!point || point.status === "not_tested" || !turns.length)
        throw new HttpError(400, "请选择原报告中有作答证据的知识点。");
      return { turns, status: point.status, hintCount: hintCount(session, id) };
    });
  }

  function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function comparison(id, userId, statistics) {
    const retest = store.retestFor(id);
    if (!retest) return {};
    const current = store.state(id, userId);
    const ids = retest.pointIds ?? [retest.pointId];
    let previous = [];
    if (ids[0] === retest.pointId && same(ids, statistics.pointResults.map(p => p.pointId))) {
      try {
        previous = readSource(retest, userId, current.courseVersionId);
      } catch (error) {
        // A deleted source must not prevent reading the new report.
        if (!(error instanceof HttpError)) throw error;
      }
    }
    const comparisons = ids.map((pointId, index) => ({
      pointId, previous: previous[index] ?? null, hintCount: hintCount(current, pointId),
    }));
    if (retest.filters) return { retest, comparisons };
    return { retest, previous: comparisons[0].previous, hintCount: comparisons[0].hintCount };
  }

  function selection(input) {
    if (input?.filters === undefined && input?.pointIds === undefined)
      return { pointId: field(input?.pointId, "复测知识点 ID", { max: 60 }) };
    const keys = Object.keys(filters);
    if (input.pointId !== undefined || !Array.isArray(input.filters) || !input.filters.length ||
        !input.filters.every(key => keys.includes(key)) || !Array.isArray(input.pointIds) || !input.pointIds.length)
      throw new HttpError(400, "请选择有效的复测条件和知识点。");
    const pointIds = [...new Set(input.pointIds.map(id => field(id, "复测知识点 ID", { max: 60 })))];
    return { pointId: pointIds[0], filters: keys.filter(key => input.filters.includes(key)), pointIds };
  }

  router.post("/assessments", (req, res) => {
    const clientRequestId = field(req.body?.clientRequestId, "请求 ID", {
      max: 128,
    });
    const courseVersionId = field(req.body?.courseVersionId, "课程版本 ID", {
      max: 128,
    });
    const input = req.body?.retest;
    const retest = input === undefined ? null : {
      assessmentId: field(input?.assessmentId, "来源测评 ID", { max: 128 }),
      reportId: field(input?.reportId, "来源报告 ID", { max: 128 }),
      ...selection(input),
    };
    const userId = req.user.id;
    const assessment = transaction(() => {
      if (retest) readSource(retest, userId, courseVersionId);
      const duplicate = store.existing.get(userId, clientRequestId);
      if (duplicate) {
        const previous = store.state(duplicate.id, userId);
        if (!previous) throw conflict('该测评记录已删除，请重新开始测评。');
        const link = store.retestFor(previous.id);
        if (previous.courseVersionId !== courseVersionId || link?.assessmentId !== retest?.assessmentId ||
            link?.reportId !== retest?.reportId || link?.pointId !== retest?.pointId ||
            !same(link?.pointIds, retest?.pointIds) || !same(link?.filters, retest?.filters))
          throw conflict("请求 ID 已用于其他测评。");
        return previous;
      }
      const { topicId, course } = courseStore.getVersion(
        req.user,
        courseVersionId,
        { allowDeletedHistory: false },
      );
      if (retest) {
        const points = (retest.pointIds ?? [retest.pointId]).map(id => course.points.find(item => item.id === id));
        if (points.some(point => !point) || course.id !== courseVersionId) throw conflict("课程版本与复测知识点不匹配。");
        const snapshot = { ...course, points, retestFilters: retest.filters };
        return store.state(store.create(userId, clientRequestId, topicId, snapshot, true, retest), userId);
      }
      const active = req.body?.reuseActive === true && store.activeForVersion.get(userId, courseVersionId);
      if (active) {
        store.addStartAlias.run(userId, clientRequestId, active.id);
        return store.state(active.id, userId);
      }
      return store.state(
        store.create(userId, clientRequestId, topicId, course, !legacyAssessments),
        userId,
      );
    });
    send(res, assessment, 202);
  });

  router.get("/assessments/active", (req, res) => {
    const versionId = field(req.query.courseVersionId, "课程版本 ID", { max: 128 });
    courseStore.getVersion(req.user, versionId, { allowDeletedHistory: false });
    const active = store.activeForVersion.get(req.user.id, versionId);
    res.json({ assessmentId: active?.id ?? null });
  });

  router.get("/assessments/:id", (req, res) => {
    const assessment = store.state(req.params.id, req.user.id);
    if (!assessment) throw missing();
    res.json({ assessment });
  });

  router.get("/assessments/:id/revision", (req, res) => {
    const row = store.readRevision.get(req.params.id, req.user.id);
    if (!row) throw missing();
    res.json({ sync: syncKey(row) });
  });

  router.get("/assessments/:id/events", (req, res) => {
    const row = owned(req);
    streams.add(res);
    res.once("close", () => streams.delete(res));
    assessmentStream(req, res, store, worker, row.id);
  });

  const accept = db.prepare(`UPDATE assessments SET revision = revision + 1,
    answer_count = answer_count + ?, status = ?, end_reason = ?, current_point_id = ?
    WHERE id = ? AND owner_id = ? AND revision = ? AND status = 'active'`);

  function command(req, res, finish) {
    const result = transaction(() => {
      const row = owned(req);
      const clientRequestId = field(req.body?.clientRequestId, "请求 ID", {
        max: 128,
      });
      if (store.existingCommand.get(row.id, clientRequestId)) {
        return { assessment: store.state(row.id, req.user.id), status: 200 };
      }

      const expectedRevision = req.body?.expectedRevision;
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
        throw new HttpError(400, "测评版本无效。");
      if (row.revision !== expectedRevision)
        throw conflict("测评状态已更新，请刷新后继续。");
      if (row.status !== "active") throw conflict("该测评已经结束。");
      const job = store.readJob.get(row.current_job_id);
      if (job.status !== "completed")
        throw conflict(
          job.status === "failed"
            ? "请先重试失败的步骤。"
            : "测评正在处理，请稍候。",
        );

      const mastery = store.advanced.read(row.id);
      const action = finish ? "finish" : req.body?.action;
      if (!finish && !["answer", "unknown", "hint"].includes(action))
        throw new HttpError(400, "无效的回答操作。");
      if (action === "hint" && row.hint_level >= 2)
        throw conflict("当前知识点的两级提示已用完。");
      const isLearnerTurn = action === "answer" || action === "unknown";
      if (!mastery && isLearnerTurn && row.answer_count >= 3)
        throw conflict("当前知识点已达到三次回答上限。");
      const content =
        action === "answer"
          ? field(req.body?.content, "回答内容", { max: 4000, trim: !mastery })
          : "我不知道";

      const updated = accept.run(
        Number(isLearnerTurn && !mastery),
        finish ? "finishing" : "active",
        finish ? "early" : null,
        finish ? null : row.current_point_id,
        row.id,
        req.user.id,
        expectedRevision,
      );
      if (updated.changes !== 1)
        throw conflict("测评状态已更新，请刷新后继续。");

      const turnId = isLearnerTurn
        ? store.appendTurn(
            row.id,
            row.current_point_id,
            "learner",
            action,
            content,
            row.hint_level,
          )
        : null;
      const commandId = randomUUID();
      store.addCommand.run(
        commandId,
        row.id,
        clientRequestId,
        expectedRevision,
        action,
        row.current_point_id,
        turnId,
      );
      store.enqueue(row.id, finish ? "report" : "evaluate", commandId);
      return { assessment: store.state(row.id, req.user.id), status: 202 };
    });
    send(res, result.assessment, result.status);
  }

  router.post("/assessments/:id/answers", (req, res) =>
    command(req, res, false),
  );
  router.post("/assessments/:id/finish", (req, res) => command(req, res, true));

  router.get("/assessments/:id/report", (req, res) => {
    const row = store.reportWithJob.get(req.params.id, req.user.id);
    if (!row) throw missing();
    const report = row.report_json ? JSON.parse(row.report_json) : null;
    const mastery = store.advanced.read(req.params.id);
    const statistics = mastery?.statistics ?? null;
    const status = report ? "ready" : statistics ? (row.status === "failed" ? "narrativeFailed" : "statisticsReady") : "generating";
    res.json({
      report,
      ...(statistics ? comparison(req.params.id, req.user.id, statistics) : {}),
      ...(mastery ? { statistics, status } : {}),
      job: row.id
        ? {
            id: row.id,
            status: row.status,
            attempt: row.attempt,
            error: row.error,
          }
        : null,
    });
  });

  function retry(req, res, narrativeOnly = false) {
    const assessment = transaction(() => {
      const row = owned(req);
      if (narrativeOnly && (!store.advanced.read(row.id)?.statistics || store.readJob.get(row.current_job_id)?.kind !== "report"))
        throw conflict("报告统计尚未生成。");
      const requeued = db
        .prepare(
          "UPDATE assessment_jobs SET status = 'queued', error = NULL, format_retries = 0 WHERE id = ? AND status = 'failed'",
        )
        .run(row.current_job_id);
      if (requeued.changes)
        db.prepare(
          "UPDATE assessments SET revision = revision + 1 WHERE id = ?",
        ).run(row.id);
      return store.state(row.id, req.user.id);
    });
    send(res, assessment, assessment.processing ? 202 : 200);
  }
  router.post("/assessments/:id/retry", (req, res) => retry(req, res));
  router.post("/assessments/:id/report/narrative", (req, res) => retry(req, res, true));
  return () => { for (const response of streams) response.end(); };
}
