import data from "../tests/quality/cases.json" with { type: "json" };
import { createModelAdapter, ModelError } from "../server/ai.js";
import { evaluate, narrative } from "../server/assessment/advanced.js";
import { reportText } from "../server/assessment/validation.js";
import { initialPoint, levels, decideRound, finalizePoint, masteryStatistics } from "../shared/mastery.js";

const [point, unseen] = data.course.points;
const ratio = (n, total) => total ? n + "/" + total : "无样本";

export function summarize(rows) {
  const count = key => rows.filter(row => row[key]).length;
  const sum = key => rows.reduce((n, row) => n + row[key], 0);
  return {
    agreement: ratio(count("matched"), rows.length),
    validEvidence: ratio(sum("valid"), sum("references")),
    hintErrors: ratio(count("hintError"), count("hinted")),
    hintedReports: count("hintReport"),
    timeouts: count("timeout"), failures: rows.filter(row => row.errors.length).length,
  };
}

// Exercise both production JSON decoders without sending any requests.
async function simulate(item, row, faults, signal) {
  const number = faults && Number(item.caseId.slice(-2));
  if (number === 4) return new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const complete = value => Response.json({ choices: [{ message: { content: value } }] });
  if (number === 3) return complete("{");
  if (row.stage === "round") {
    const correctness = number === 1 ? "incorrect" :
      ({ partial: "partial", misconception: "incorrect" }[item.category] ?? "correct");
    const covered = { correct: [0, 1], partial: [0], incorrect: [] }[correctness];
    return complete(JSON.stringify({ correctness, covered, missing: [0, 1].slice(covered.length),
      misconceptions: correctness === "incorrect" ? [0] : [], rationale: "检查变量绑定与更新。" }));
  }
  return complete(JSON.stringify({
    claims: [{ pointId: point.id, title: "闭包", description: number === 13 ? "已独立完成。" : "本轮讨论了变量绑定。",
      evidenceIds: [number === 2 ? "invented" : item.caseId.replace("closure-", "turn-")] }],
    suggestions: [{ pointId: unseen.id, action: "练习解释作用域。", evidenceIds: [] }],
  }));
}

function inspectReport(raw, item, row) {
  for (const field of ["claims", "suggestions"]) {
    if (!Array.isArray(raw?.[field])) continue;
    for (const entry of raw[field]) {
      const ids = entry?.evidenceIds;
      if (Array.isArray(ids)) {
        row.references += ids.length;
        if (entry.pointId === item.pointId)
          row.valid += ids.filter((id, i) => ids.indexOf(id) === i && item.allowedEvidence.includes(id)).length;
      }
      if (!row.hinted) continue;
      for (const key of field === "claims" ? ["title", "description"] : ["action"]) {
        if (typeof entry?.[key] !== "string") continue;
        row.hintReport = true;
        try {
          reportText(entry[key], key, 500, "assisted", { recommendation: key === "action" });
        } catch (error) {
          if (error.message.includes("本次评定不一致")) row.hintError = true;
        }
      }
    }
  }
}

async function runCase(item, mode, env, timeoutMs) {
  const start = performance.now();
  const row = { caseId: item.caseId, stage: "round", hinted: item.hintCount > 0,
    expectedCorrect: item.expectedCorrect, matched: false, valid: 0, references: 0,
    hintError: false, timeout: false, errors: [] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const ai = createModelAdapter({ env, request: (url, options) => mode === "real"
    ? fetch(url, { ...options, signal: controller.signal })
    : simulate(item, row, mode === "faults", controller.signal) });
  try {
    const turn = { id: item.caseId.replace("closure-", "turn-"), pointId: point.id,
      kind: "answer", role: "learner", content: item.answer, hintLevel: item.hintCount };
    const turns = [{ id: "question", pointId: point.id, role: "assistant", kind: "question", content: item.question }];
    if (row.hinted) turns.push({ id: "hint", pointId: point.id, role: "assistant", kind: "hint",
      content: "提示后作答。想想外部变量重新赋值的情况。" });
    turns.push(turn);
    const state = initialPoint(point.targetLevel);
    const raw = await ai.assessRound({ point, level: levels[state.currentLevel], turns,
      answer: item.answer, priorMisconceptions: [] });
    const result = evaluate(raw, point, state, turn, []);
    row.correctness = result.correctness;
    row.matched = (result.correctness === "correct") === item.expectedCorrect;
    if (!row.matched) row.errors.push("correctness_mismatch");

    row.stage = "report";
    const decision = decideRound(state, result);
    const statistics = masteryStatistics([
      { ...finalizePoint(decision.point), pointId: point.id, evidenceTurnIds: [turn.id] },
      { ...finalizePoint(initialPoint("理解")), pointId: unseen.id, evidenceTurnIds: [] },
    ]);
    const events = [{ ...result, pointId: point.id, learnerTurnId: turn.id, nextAction: decision.action,
      misconceptionDetails: result.misconceptions.map(i => point.misconceptions[i]) }];
    const report = await ai.narrative({ statistics, turns, events });
    inspectReport(report, item, row);
    narrative(report, statistics, turns, events);
    row.stage = "complete";
  } catch (error) {
    row.timeout = controller.signal.aborted;
    if (!row.timeout && !(error instanceof ModelError)) throw error;
    row.errors.push(row.timeout ? "timeout" : error.message);
  } finally {
    clearTimeout(timer);
  }
  return { ...row, elapsedMs: +(performance.now() - start).toFixed(2) };
}

export async function runQuality(mode = "mock") {
  if (!["mock", "faults", "real"].includes(mode)) throw new Error("Unknown mode");
  const env = mode === "real" ? process.env : { AI_LEARN_MODEL: "mock", AI_LEARN_API_KEY: "synthetic" };
  const timeoutMs = mode === "faults" ? 100 : Number(env.AI_LEARN_TIMEOUT_MS ?? 120000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new Error("Invalid timeout");
  if (!createModelAdapter({ env }).configured) throw new Error("Missing model or API key");
  const rows = [];
  for (const item of data.cases) rows.push(await runCase(item, mode, env, timeoutMs));
  return { mode, model: env.AI_LEARN_MODEL || env.OPENAI_MODEL, promptVersion: "assessRound+narrative-d367792-v1",
    dataset: data.version, course: data.course.id, timeoutMs, summary: summarize(rows), rows };
}

if (import.meta.main) {
  const flag = process.argv[2] ?? "--mock";
  if (process.argv.length > 3 || !["--mock", "--faults", "--real"].includes(flag))
    throw new Error("Use --mock, --faults or --real");
  console.log(JSON.stringify(await runQuality(flag.slice(2)), null, 2));
}
