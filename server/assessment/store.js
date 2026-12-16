import { randomUUID } from "node:crypto";
import { openAdvancedStore } from "./advanced.js";

export function syncKey(row) {
  return [row.revision, row.current_job_id, row.job_status, row.job_attempt];
}

export function openAssessmentStore({ db, transaction }) {
  const advanced = openAdvancedStore(db);
  const readRevision = db.prepare(`SELECT a.revision, a.current_job_id, j.status AS job_status, j.attempt AS job_attempt
    FROM assessments a LEFT JOIN assessment_jobs j ON j.id = a.current_job_id
    WHERE a.id = ? AND a.owner_id = ? AND a.deleted_at IS NULL`);
  const readState = db.prepare(`
    SELECT a.*, j.status AS job_status, j.attempt AS job_attempt, j.error AS job_error, j.kind AS job_kind,
      c.action AS current_action,
      (SELECT json_group_array(json_object('id', id, 'turnNo', turn_no, 'role', role, 'kind', kind,
        'content', content, 'pointId', point_id, 'hintLevel', hint_level))
        FROM (SELECT * FROM assessment_turns WHERE assessment_id = a.id ORDER BY turn_no)) AS turns_json,
      (SELECT json_group_array(json(evaluation_json))
        FROM assessment_evaluations WHERE assessment_id = a.id) AS evaluations_json
    FROM assessments a LEFT JOIN assessment_jobs j ON j.id = a.current_job_id
      LEFT JOIN assessment_commands c ON c.id = j.command_id
    WHERE a.id = ? AND a.owner_id = ? AND a.deleted_at IS NULL
  `);
  const readAssessment = db.prepare("SELECT * FROM assessments WHERE id = ?");
  const owned = db.prepare(
    "SELECT * FROM assessments WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
  );
  const existing = db.prepare(
    `SELECT id FROM assessments WHERE owner_id = ?1 AND client_request_id = ?2
    UNION ALL SELECT assessment_id AS id FROM assessment_start_aliases WHERE owner_id = ?1 AND request_id = ?2 LIMIT 1`,
  );
  const addStartAlias = db.prepare("INSERT INTO assessment_start_aliases VALUES (?, ?, ?)");
  const history =
    db.prepare(`SELECT id, topic_title AS topicTitle, version_id AS courseVersionId,
    CASE WHEN EXISTS (SELECT 1 FROM assessment_retests WHERE assessment_id = assessments.id)
      THEN json_extract(snapshot_json, '$.points[0].title') END AS retestTitle,
    CASE WHEN json_type(snapshot_json, '$.retestFilters') THEN json_array_length(snapshot_json, '$.points') END AS queueSize,
    status, created_at AS createdAt FROM assessments WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC`);
  const sourceLink = db.prepare(`SELECT source_id AS assessmentId, report_id AS reportId, point_id AS pointId,
    snapshot_json FROM assessment_retests JOIN assessments ON assessments.id = assessment_id WHERE assessment_id = ?`);
  function retestFor(id) {
    const saved = sourceLink.get(id);
    if (!saved) return;
    const { snapshot_json, ...link } = saved;
    // v5 stores the first point. The immutable snapshot preserves the full ordered selection.
    const { points, retestFilters } = JSON.parse(snapshot_json);
    if (retestFilters) return { ...link, filters: retestFilters, pointIds: points.map(p => p.id) };
    return link;
  }
  const activeForVersion = db.prepare(`SELECT id FROM assessments WHERE owner_id = ? AND version_id = ?
    AND NOT EXISTS (SELECT 1 FROM assessment_retests WHERE assessment_id = assessments.id)
    AND deleted_at IS NULL AND status = 'active' ORDER BY created_at DESC, rowid DESC LIMIT 1`);
  const versionHistory = db.prepare(
    "SELECT 1 FROM assessments WHERE owner_id = ? AND version_id = ? AND deleted_at IS NULL LIMIT 1",
  );
  const topicTitle = db.prepare(
    "SELECT title, deleted_at FROM topics WHERE id = ?",
  );
  const readCommand = db.prepare(
    "SELECT * FROM assessment_commands WHERE id = ?",
  );
  const existingCommand = db.prepare(
    "SELECT 1 FROM assessment_commands WHERE assessment_id = ? AND client_request_id = ?",
  );
  const addCommand = db.prepare(`INSERT INTO assessment_commands
    (id, assessment_id, client_request_id, expected_revision, action, point_id, learner_turn_id) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const readJob = db.prepare(
    "SELECT id, status, kind, attempt, error FROM assessment_jobs WHERE id = ?",
  );
  const reportWithJob = db.prepare(`
    SELECT r.report_json, j.id, j.status, j.attempt, j.error FROM assessments a
      LEFT JOIN assessment_reports r ON r.assessment_id = a.id
      LEFT JOIN assessment_jobs j ON j.id = a.current_job_id AND j.kind = 'report'
      WHERE a.id = ? AND a.owner_id = ? AND a.deleted_at IS NULL
  `);

  function enqueue(id, kind, commandId = null) {
    const jobId = randomUUID();
    db.prepare(
      "INSERT INTO assessment_jobs (id, assessment_id, command_id, kind, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(jobId, id, commandId, kind, new Date().toISOString());
    db.prepare("UPDATE assessments SET current_job_id = ? WHERE id = ?").run(
      jobId,
      id,
    );
  }

  function create(ownerId, clientRequestId, topicId, course, useMastery, retest) {
    const id = randomUUID();
    const title = topicTitle.get(topicId).title;
    db.prepare(
      `INSERT INTO assessments
      (id, owner_id, client_request_id, version_id, topic_id, topic_title, snapshot_json, current_point_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      ownerId,
      clientRequestId,
      course.id,
      topicId,
      title,
      JSON.stringify(course),
      course.points[0].id,
      new Date().toISOString(),
    );
    if (retest) {
      db.prepare("INSERT INTO assessment_retests (assessment_id, source_id, report_id, point_id) VALUES (?, ?, ?, ?)")
        .run(id, retest.assessmentId, retest.reportId, retest.pointId);
    }
    if (useMastery) advanced.init(id, course);
    enqueue(id, "question");
    return id;
  }

  function context(row) {
    const course = JSON.parse(row.snapshot_json);
    const turns = JSON.parse(row.turns_json);
    const saved = new Map(
      JSON.parse(row.evaluations_json).map((item) => [item.pointId, item]),
    );
    const evaluations = course.points.map(
      ({ id }) =>
        saved.get(id) ?? {
          pointId: id,
          coverage: "untested",
          judgment: "untested",
          evidenceTurnIds: [],
          comment: null,
          misconception: null,
        },
    );
    return { course, turns, evaluations };
  }

  function state(id, ownerId) {
    const row = readState.get(id, ownerId);
    if (!row) return null;
    const { turns, evaluations } = context(row);
    const mastery = advanced.read(id);
    let learnerRound = 0;
    const messages = mastery ? turns.map((turn) => ({
      ...turn, learnerRound: turn.role === "learner" ? ++learnerRound : null,
    })) : turns;
    return {
      id: row.id,
      courseVersionId: row.version_id,
      topicId: row.topic_id,
      topicTitle: row.topic_title,
      status: row.status,
      revision: row.revision,
      sync: syncKey(row),
      currentPointId: row.current_point_id,
      turns: messages,
      evaluations,
      ...(mastery ? {
        mastery: mastery.points, learnerRound,
        evaluationEvents: evaluationEvents(id),
        lastCommandId: lastCommand.get(id)?.client_request_id ?? null,
        processingPhase: row.job_status === "failed" ? "error" :
          (row.job_kind === "question" || row.current_action === "hint" || advanced.readCheckpoint(row.current_job_id)) ? "tutor" : "waiting",
      } : {}),
      hintLevel: row.hint_level,
      answerCount: row.answer_count,
      endReason: row.end_reason,
      error: row.job_error,
      processing: ["queued", "running"].includes(row.job_status),
      canRetry: row.job_status === "failed",
      canStartNew: topicTitle.get(row.topic_id).deleted_at === null,
      createdAt: row.created_at,
    };
  }

  function appendTurn(assessmentId, pointId, role, kind, content, hintLevel, id = randomUUID()) {
    db.prepare(
      `INSERT INTO assessment_turns (id, assessment_id, turn_no, role, kind, content, point_id, hint_level)
      VALUES (?, ?, (SELECT coalesce(max(turn_no), 0) + 1 FROM assessment_turns WHERE assessment_id = ?), ?, ?, ?, ?, ?)`,
    ).run(
      id,
      assessmentId,
      assessmentId,
      role,
      kind,
      content,
      pointId,
      hintLevel,
    );
    return id;
  }

  const readEvaluationEvents = db.prepare(`
    SELECT e.event_json FROM assessment_turns t
    JOIN assessment_evaluation_events e ON e.learner_turn_id = t.id
    WHERE t.assessment_id = ? ORDER BY t.turn_no
  `);

  function evaluationEvents(id) {
    return readEvaluationEvents
      .all(id)
      .map((row) => JSON.parse(row.event_json));
  }

  const lastCommand = db.prepare("SELECT client_request_id FROM assessment_commands WHERE assessment_id = ? ORDER BY rowid DESC LIMIT 1");

  function saveEvaluationEvent(learnerTurn, evaluation) {
    const event = {
      ...evaluation,
      learnerTurnId: learnerTurn.id,
      evidenceTurnIds: [learnerTurn.id],
      action: learnerTurn.kind,
      hintLevel: learnerTurn.hintLevel,
    };
    db.prepare(
      "INSERT INTO assessment_evaluation_events (learner_turn_id, event_json) VALUES (?, ?)",
    ).run(learnerTurn.id, JSON.stringify(event));
  }

  function saveEvaluation(id, evaluation, learnerTurn) {
    saveEvaluationEvent(learnerTurn, evaluation);
    db.prepare(
      `INSERT INTO assessment_evaluations (assessment_id, point_id, evaluation_json) VALUES (?, ?, ?)
      ON CONFLICT(assessment_id, point_id) DO UPDATE SET evaluation_json = excluded.evaluation_json`,
    ).run(id, evaluation.pointId, JSON.stringify(evaluation));
  }

  return {
    db,
    transaction,
    readAssessment,
    readState,
    readRevision,
    advanced,
    owned,
    existing,
    addStartAlias,
    history,
    versionHistory,
    activeForVersion,
    retestFor,
    readCommand,
    existingCommand,
    addCommand,
    readJob,
    reportWithJob,
    enqueue,
    create,
    context,
    state,
    appendTurn,
    evaluationEvents,
    saveEvaluation,
    saveEvaluationEvent,
  };
}
