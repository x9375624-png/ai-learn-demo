import { randomUUID } from "node:crypto";
import { ModelFormatError } from "../ai.js";

const judgments = new Set([
  "independent",
  "assisted",
  "partial",
  "needs_review",
]);
const invalid = (field) =>
  new ModelFormatError("模型输出格式无效：" + field + "，请重试。");

export function modelText(value, field, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw invalid(field);
  return value.trim();
}

export function modelQuestion(value) {
  const question = modelText(value, "问题", 500);
  if (
    question.match(/[？?]/g)?.length !== 1 ||
    !/[？?]$/.test(question)
  ) {
    throw invalid("每轮必须只有一个问题");
  }
  if (/(?:参考|标准|正确)答案|答案(?:是|为|[:：])/.test(question))
    throw invalid("问题包含答案提示");
  return question;
}

export function modelTutorQuestion(value) {
  const question = modelText(value, "问题", 500);
  const prose = question.replace(/```[^]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
  const questionMarks = prose.match(/[？?]/g)?.length ?? 0;
  if (questionMarks > 1) throw invalid("导师正文只能提出一个问题");
  const asksForWork = /(?:请|试着)(?:结合|用|说明|解释|预测|判断|比较|写出|给出|指出|描述|分析|完成|改写|修改|实现|找出|推导|计算|选择|举例|简述|列出)/.test(prose);
  if (!questionMarks && !asksForWork) throw invalid("导师回复缺少明确的作答任务");
  if (/(?:参考|标准|正确)答案|答案(?:是|为|[:：])/.test(prose))
    throw invalid("问题包含答案提示");
  return question;
}

export function modelEvaluation(raw, point, turns, action, hintLevel) {
  if (!judgments.has(raw?.judgment)) throw invalid("评价等级");
  const evidence = turns.filter((turn) => turn.role === "learner");
  const assisted =
    hintLevel > 0 || evidence.some((turn) => turn.kind === "unknown");
  let judgment = raw.judgment;
  if (action === "unknown") judgment = "needs_review";
  else if (assisted && judgment === "independent") judgment = "assisted";
  return {
    pointId: point.id,
    coverage: "tested",
    judgment,
    evidenceTurnIds: evidence.map((turn) => turn.id),
    comment:
      action === "unknown"
        ? "本轮选择了不知道。"
        : modelText(raw.feedback, "回答反馈", 1000),
    misconception:
      action === "unknown" || raw.misconception === null
        ? null
        : modelText(raw.misconception, "误区", 500),
  };
}

export function reportText(value, field, max, judgment, { recommendation = false } = {}) {
  const text = modelText(value, field, max);
  if (
    /(?:已经?|完全|牢固|稳定|长期|永久)(?:地)?(?:掌握|记住|保持)|(?:绝|永远|再也|一直|以后|将来|从此|今后|长期)[^。！？\n]{0,16}(?:不会忘记|不会遗忘|记得|记住|保持|掌握)|long[- ]term (?:mastery|retention)|never forget|remember forever/iu.test(
      text,
    )
  ) {
    throw invalid("报告内容超出本次测评观察范围");
  }
  const affirmativeText = text.replace(
    /(?:并未|尚未|未能|没有|不能|无法|不算|未|不能确认)(?:证明|表现出|体现|达到|展示|做到)?(?:能|够|够达到|成功)?独立(?:地)?(?:完成|掌握|作答|回答|解决|应用)/g,
    "",
  );
  const independenceClaim = recommendation
    ? /(?:已经?|本次|本轮|刚刚|成功|能够|现可)(?:能|够|经|成功|顺利|正确|准确|完全|自行|自主|地)*独立(?:地)?(?:完成|掌握|作答|回答|解决|应用)|独立(?:地)?(?:完成|掌握|作答|回答|解决|应用)了/
    : /独立(?:地)?(?:完成|掌握|作答|回答|解决|应用)/;
  if (judgment !== "independent" && independenceClaim.test(affirmativeText)) {
    throw invalid("报告内容与本次评定不一致");
  }
  return text;
}

function describeMisconceptions(events, pointId) {
  const observations = new Map();
  const completions = [];
  for (const [index, event] of events.entries()) {
    if (event.pointId !== pointId) continue;
    if (event.misconception) {
      const previous = observations.get(event.misconception);
      const observedTurnIds = [
        ...(previous?.observedTurnIds ?? []),
        event.learnerTurnId,
      ];
      observations.set(event.misconception, {
        observedTurnIds,
        lastObserved: index,
      });
    } else if (
      event.action === "answer" &&
      ["independent", "assisted"].includes(event.judgment)
    ) {
      completions.push({ index, turnId: event.learnerTurnId });
    }
  }
  return Array.from(
    observations,
    ([description, { observedTurnIds, lastObserved }]) => {
      const correctionTurnIds = completions
        .filter((completion) => completion.index > lastObserved)
        .map((completion) => completion.turnId);
      return {
        description,
        observedTurnIds,
        correctionTurnIds,
        status: correctionTurnIds.length
          ? "correction_unverified"
          : "unresolved",
      };
    },
  );
}

function summarize(evaluations) {
  const counts = {
    independent: 0,
    assisted: 0,
    partial: 0,
    needs_review: 0,
    untested: 0,
  };
  for (const evaluation of evaluations) counts[evaluation.judgment]++;
  return `本次测评：独立完成 ${counts.independent} 项，辅助完成 ${counts.assisted} 项，部分完成 ${counts.partial} 项，待复习 ${counts.needs_review} 项，未测 ${counts.untested} 项。未测不作能力判断。未验证长期保持。`;
}

export function modelReport(
  raw,
  assessment,
  { course, evaluations, turns, evaluationEvents },
) {
  const results = raw?.pointResults;
  if (!Array.isArray(results) || results.length !== course.points.length)
    throw invalid("报告知识点列表");
  const byPoint = new Map(results.map((point) => [point?.pointId, point]));
  const pointResults = course.points.map((point, index) => {
    const evaluation = evaluations[index];
    const candidate = byPoint.get(point.id);
    if (!candidate) throw invalid("报告知识点 ID");
    const evidence = candidate.evidenceTurnIds;
    const allowed = new Set(
      turns
        .filter((turn) => turn.pointId === point.id && turn.role === "learner")
        .map((turn) => turn.id),
    );
    const tested = evaluation.coverage === "tested";
    if (
      !Array.isArray(evidence) ||
      (tested ? evidence.length === 0 : evidence.length !== 0) ||
      evidence.length > allowed.size ||
      new Set(evidence).size !== evidence.length ||
      evidence.some((id) => typeof id !== "string" || !allowed.has(id))
    )
      throw invalid("报告证据轮次");

    return {
      pointId: point.id,
      title: point.title,
      judgment: evaluation.judgment,
      evidenceTurnIds: evidence,
      misconceptions: describeMisconceptions(evaluationEvents, point.id),
      comment: tested
        ? reportText(candidate.comment, "知识点评语", 1000, evaluation.judgment)
        : "本次测评未收集到该知识点的作答证据。",
      recommendation: tested
        ? reportText(candidate.recommendation, "复习建议", 700, evaluation.judgment, { recommendation: true })
        : "复习此知识点后，可在新测评中尝试作答。",
    };
  });
  return {
    id: randomUUID(),
    assessmentId: assessment.id,
    courseVersionId: course.id,
    summary: summarize(evaluations),
    pointResults,
    retentionNotice: "本报告基于本次回答的有限证据，尚未验证长期保持。",
  };
}
