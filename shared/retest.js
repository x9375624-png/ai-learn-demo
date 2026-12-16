export const filters = {
  misconception: "出现误区",
  missing: "遗漏要点",
  incorrect: "答错或不知道",
  hints: "使用过提示",
};

export function hintCount(session, pointId) {
  return session.turns.filter(t => t.pointId === pointId && t.kind === "hint").length +
    session.evaluationEvents.filter(e => e.pointId === pointId && ["hint", "counter"].includes(e.nextAction)).length;
}

export function retestQueue(statistics, session, selected) {
  const queue = new Map();
  for (const point of statistics.pointResults) {
    const { pointId } = point;
    if (queue.has(pointId) || point.status === "not_tested" || !point.evidenceTurnIds.length) continue;
    const events = session.evaluationEvents.filter(e => e.pointId === pointId);
    const hints = hintCount(session, pointId);
    const matches = {
      misconception: events.some(e => e.misconceptions.length),
      missing: events.some(e => e.missing.length),
      incorrect: events.some(e => e.correctness === "incorrect"),
      hints: hints > 0,
    };
    const reasons = Object.keys(filters).filter(key => matches[key] && selected.includes(key));
    if (reasons.length) queue.set(pointId, { pointId, title: point.title, reasons, hints });
  }
  return [...queue.values()];
}
