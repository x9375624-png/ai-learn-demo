export const levels = ["记忆", "理解", "应用", "迁移"];
export const masteryLabels = {
  not_tested: "未测",
  testing: "测评中",
  mastered: "已掌握",
  partial: "部分掌握",
  not_mastered: "未掌握",
};

export function targetIndex(value) {
  const text = String(value).trim().toLowerCase();
  if (/迁移|transfer/.test(text)) return 3;
  if (/应用|运用|apply|application/.test(text)) return 2;
  if (/记忆|记住|识记|remember|recall|memory/.test(text)) return 0;
  return 1;
}

export function initialPoint(target) {
  const targetLevel = targetIndex(target);
  return {
    targetLevel,
    currentLevel: Math.min(1, targetLevel),
    passedLevels: [],
    roundCount: 0,
    partialCount: 0,
    incorrectCount: 0,
    status: "testing",
  };
}

export function finalizePoint(point) {
  let status = "not_tested";
  if (point.passedLevels.includes(point.targetLevel)) status = "mastered";
  else if (point.passedLevels.length) status = "partial";
  else if (point.roundCount) status = "not_mastered";
  return { ...point, status, currentLevel: null };
}

export function decideRound(point, evaluation) {
  const { correctness, misconceptions } = evaluation;
  const next = {
    ...point,
    roundCount: point.roundCount + 1,
    partialCount: point.partialCount + Number(correctness === "partial"),
    incorrectCount: point.incorrectCount + Number(correctness === "incorrect"),
  };
  if (correctness === "correct") {
    next.passedLevels = [...new Set([...point.passedLevels, point.currentLevel])];
  }
  if (next.incorrectCount >= 2) return { action: "explain", point: finalizePoint(next) };
  if (next.passedLevels.includes(point.targetLevel) || next.partialCount >= 3 || next.roundCount >= 7)
    return { action: "conclude", point: finalizePoint(next) };
  if (correctness === "correct") {
    next.currentLevel++;
    return { action: "levelup", point: next };
  }
  if (misconceptions.length) return { action: "counter", point: next };
  return { action: correctness === "incorrect" ? "hint" : "probe", point: next };
}

export function masteryStatistics(results) {
  const tested = results.filter((point) => point.status !== "not_tested");
  const sum = tested.reduce((total, point) => {
    if (point.status === "mastered") return total + 1;
    if (!point.passedLevels.length) return total;
    return total + 0.9 * (Math.max(...point.passedLevels) + 1) / (point.targetLevel + 1);
  }, 0);
  return {
    score: tested.length ? Math.round(sum / tested.length * 1000) / 10 : null,
    tested: tested.length,
    total: results.length,
    pointResults: results,
  };
}
