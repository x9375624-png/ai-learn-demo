import { randomUUID } from "node:crypto";
import { ModelFormatError } from "../ai.js";
import { levels, initialPoint, decideRound, finalizePoint, masteryStatistics } from "../../shared/mastery.js";
import { modelText, modelTutorQuestion, reportText } from "./validation.js";

const parse = (value) => JSON.parse(value);
const Invalid = (label) => new ModelFormatError("模型输出格式无效：" + label + "，请重试。");

export function openAdvancedStore(db) {
  const insert = db.prepare("INSERT INTO assessment_mastery (assessment_id, points_json) VALUES (?, ?)");
  const load = db.prepare("SELECT * FROM assessment_mastery WHERE assessment_id = ?");
  const update = db.prepare("UPDATE assessment_mastery SET points_json = ? WHERE assessment_id = ?");
  const saveStatistics = db.prepare("UPDATE assessment_mastery SET statistics_json = ? WHERE assessment_id = ?");
  const checkpoint = db.prepare("SELECT decision_json FROM assessment_round_checkpoints WHERE job_id = ?");
  const saveCheckpoint = db.prepare("INSERT INTO assessment_round_checkpoints VALUES (?, ?)");
  return {
    init(id, course) {
      const points = course.points.map((point, i) => {
        const state = initialPoint(point.targetLevel);
        return { pointId: point.id, title: point.title, ...(i ? finalizePoint(state) : state) };
      });
      insert.run(id, JSON.stringify(points));
    },
    read(id) {
      const row = load.get(id);
      return row && { points: parse(row.points_json), statistics: parse(row.statistics_json) };
    },
    update(id, points) { update.run(JSON.stringify(points), id); },
    readCheckpoint(jobId) {
      const row = checkpoint.get(jobId);
      return row && parse(row.decision_json);
    },
    saveCheckpoint(jobId, decision) { saveCheckpoint.run(jobId, JSON.stringify(decision)); },
    finish(id, points, turns) {
      const finalized = points.map((point) => ({
        ...finalizePoint(point),
        evidenceTurnIds: turns.filter((turn) => turn.role === "learner" && turn.pointId === point.pointId).map((turn) => turn.id),
      }));
      const statistics = { id: randomUUID(), ...masteryStatistics(finalized) };
      update.run(JSON.stringify(finalized), id);
      saveStatistics.run(JSON.stringify(statistics), id);
      return statistics;
    },
  };
}

function indices(value, size, label) {
  if (!Array.isArray(value) || new Set(value).size !== value.length ||
      value.some((item) => !Number.isInteger(item) || item < 0 || item >= size)) throw Invalid(label);
  return value;
}

export function evaluate(raw, point, state, learner, priorEvents) {
  if (learner.kind === "unknown") {
    return { correctness: "incorrect", covered: [], missing: [], misconceptions: [], resolvedMisconceptions: [], rationale: "学习者选择了“我不知道”。" };
  }
  if (!["correct", "partial", "incorrect"].includes(raw?.correctness)) throw Invalid("正确性");
  const covered = indices(raw.covered, point.keyPoints.length, "覆盖要点");
  const missing = indices(raw.missing, point.keyPoints.length, "遗漏要点");
  const misconceptions = indices(raw.misconceptions, point.misconceptions.length, "误区");
  if (covered.some((item) => missing.includes(item))) throw Invalid("覆盖与遗漏重叠");
  if (raw.correctness === "correct" && misconceptions.length) throw Invalid("正确性与误区冲突");
  const resolvedMisconceptions = indices(raw.resolvedMisconceptions ?? [], point.misconceptions.length, "纠正误区")
    .filter((index) => raw.correctness === "correct" && priorEvents.some((event) => event.misconceptions.includes(index)));
  return { correctness: raw.correctness, covered, missing, misconceptions, resolvedMisconceptions,
    rationale: modelText(raw.rationale, "评估理由", 500), level: state.currentLevel };
}

export function narrative(raw, statistics, turns, events) {
  const learners = new Map(turns
    .filter((turn) => turn.role === "learner" && ["answer", "unknown"].includes(turn.kind))
    .map((turn) => [turn.id, turn]));
  const byPoint = new Map(statistics.pointResults.map((point) => [point.pointId, point]));
  function references(ids, pointId, allowEmpty = false) {
    const point = byPoint.get(pointId);
    if (!point || !Array.isArray(ids) || (!allowEmpty && !ids.length) ||
      new Set(ids).size !== ids.length || ids.some((id) =>
        !point.evidenceTurnIds.includes(id) || learners.get(id)?.pointId !== pointId))
      throw Invalid("报告证据");
    return ids;
  }
  function entries(value, field) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 24) throw Invalid(field);
    return value;
  }
  function checkedText(value, field, max, pointId, ids, recommendation = false) {
    const untested = byPoint.get(pointId).status === "not_tested";
    const independent = ids.length && ids.every((id) => {
      const turn = learners.get(id);
      return turn.kind === "answer" && turn.hintLevel === 0;
    });
    const text = reportText(value, field, max, independent ? "independent" : "assisted", { recommendation });
    if (untested && /不会|不能理解|不懂|不理解|未掌握|没掌握|已掌握|薄弱|答错|不及格/.test(text))
      throw Invalid("未测知识点不能判断能力");
    return text;
  }
  const claims = entries(raw?.claims, "认知画像").map((item) => {
    const pointId = item?.pointId;
    const evidenceIds = references(item?.evidenceIds, pointId);
    return {
      title: checkedText(item.title, "画像标题", 80, pointId, evidenceIds),
      description: observation(checkedText(item.description, "画像观察", 500, pointId, evidenceIds)),
      pointId, evidenceIds,
    };
  });
  const suggestions = entries(raw?.suggestions, "复习建议").map((item) => {
    const pointId = item?.pointId;
    const evidenceIds = references(item?.evidenceIds, pointId, byPoint.get(pointId)?.status === "not_tested");
    return { pointId, evidenceIds, action: checkedText(item.action, "复习行动", 500, pointId, evidenceIds, true) };
  });
  const diagnoses = new Map();
  for (const event of events) {
    const target = byPoint.get(event.pointId);
    for (const [index, description] of event.misconceptionDetails.entries()) {
      const key = event.pointId + ":" + event.misconceptions[index];
      const item = diagnoses.get(key) ?? { pointId: target.pointId, description, evidenceIds: [], followUpIds: [], correctionIds: [] };
      item.evidenceIds.push(event.learnerTurnId);
      item.followUpIds = [];
      item.correctionIds = [];
      diagnoses.set(key, item);
    }
    if (event.correctness !== "correct") continue;
    for (const [key, item] of diagnoses) {
      if (item.pointId !== event.pointId) continue;
      item.followUpIds.push(event.learnerTurnId);
      if (event.resolvedMisconceptions?.includes(Number(key.slice(key.lastIndexOf(":") + 1))))
        item.correctionIds.push(event.learnerTurnId);
    }
  }
  return { claims, suggestions, diagnoses: [...diagnoses.values()] };
}

function observation(text) {
  if (/(?:永久|长期|永远|牢固|稳定)(?:地)?(?:掌握|保持|记住)|永不忘记/.test(text))
    throw Invalid("画像超出本次观察范围");
  return text;
}

export function createAdvancedProcessor(store, ai, { checkpoint, publish, advance }) {
  const { db, advanced } = store;
  const putReport = db.prepare("INSERT INTO assessment_reports VALUES (?, ?)");
  const finish = db.prepare("UPDATE assessments SET status = 'completed' WHERE id = ?");
  const setHint = db.prepare("UPDATE assessments SET hint_level = ? WHERE id = ?");

  function report(job, row, context, mastery) {
    const statistics = mastery.statistics ?? checkpoint(job, () => advanced.finish(row.id, mastery.points, context.turns));
    if (!statistics) return;
    const events = store.evaluationEvents(row.id);
    return (async () => {
      const suggestions = statistics.pointResults.map(({ pointId, title }) => ({
        pointId, action: `回看「${title}」的例子，合上内容后用自己的话解释，并尝试做一道练习。`, evidenceIds: [],
      }));
      const result = statistics.tested
        ? narrative(await ai.narrative({
          statistics, events, formatFeedback: job.format_error, turns: context.turns.filter((turn) => turn.role === "learner"),
        }), statistics, context.turns, events)
        : { claims: [], diagnoses: [], suggestions };
      return () => {
        putReport.run(row.id, JSON.stringify({
          id: statistics.id, assessmentId: row.id, courseVersionId: row.version_id,
          statistics, narrative: result,
        }));
        finish.run(row.id);
      };
    })();
  }

  async function prepare(job, row, context, mastery) {
    if (job.kind === "report") return report(job, row, context, mastery);
    const point = context.course.points.find((item) => item.id === row.current_point_id);
    const current = mastery.points.find((item) => item.pointId === point.id);
    const turns = context.turns.filter((item) => item.pointId === point.id);
    const command = job.kind === "evaluate" && store.readCommand.get(job.command_id);
    const learner = command && turns.find((item) => item.id === command.learner_turn_id);
    const savedDecision = learner && advanced.readCheckpoint(job.id);
    let decision = { action: job.kind === "question" ? "opening" : "requested_hint", point: current };
    if (learner) {
      decision = savedDecision;
      if (!decision) {
        const priorEvents = store.evaluationEvents(row.id).filter((event) => event.pointId === point.id);
        const raw = learner.kind === "unknown" ? null : await ai.assessRound({
          point, level: levels[current.currentLevel], turns, answer: learner.content,
          formatFeedback: job.format_error,
          priorMisconceptions: [...new Set(priorEvents.flatMap((event) => event.misconceptions))],
        });
        const result = evaluate(raw, point, current, learner, priorEvents);
        decision = decideRound(current, result);
        const event = {
          pointId: point.id,
          ...result,
          level: current.currentLevel,
          nextAction: decision.action,
          coveredDetails: result.covered.map((index) => point.keyPoints[index]),
          missingDetails: result.missing.map((index) => point.keyPoints[index]),
          misconceptionDetails: result.misconceptions.map((index) => point.misconceptions[index]),
        };
        decision.evaluation = event;
        const saved = checkpoint(job, () => {
          advanced.saveCheckpoint(job.id, decision);
          store.saveEvaluationEvent(learner, event);
          advanced.update(row.id, mastery.points.map((item) => item.pointId === point.id ? decision.point : item));
          return true;
        });
        if (!saved) return;
      }
    }

    const { action, evaluation } = decision;
    const question = ["opening", "levelup", "counter", "probe", "hint"].includes(action);
    const input = {
      action, point, turns, evaluation,
      formatFeedback: !learner || savedDecision ? job.format_error : null,
      level: levels[decision.point.currentLevel ?? evaluation?.level ?? current.targetLevel],
    };
    const kind = question ? "question" : action === "requested_hint" ? "hint" : "feedback";
    const chunks = (text) => publish(job, point.id, kind, text);
    const raw = await ai.tutorReply(input, chunks);
    const text = question ? modelTutorQuestion(raw) : modelText(raw, "导师回复", 1000);
    return () => {
      const hintLevel = Math.min(2, row.hint_level + Number(action === "requested_hint" || action === "hint" || action === "counter"));
      setHint.run(hintLevel, row.id);
      store.appendTurn(row.id, point.id, "assistant", kind, text, hintLevel, job.id);
      if (["explain", "conclude"].includes(action)) {
        const next = context.course.points[context.course.points.findIndex((item) => item.id === point.id) + 1];
        if (next) {
          const fresh = advanced.read(row.id).points.map((item) =>
            item.pointId === next.id ? { ...item, ...initialPoint(next.targetLevel) } : item);
          advanced.update(row.id, fresh);
        }
        advance(row, context.course, point, command.id);
      }
    };
  }

  return prepare;
}
