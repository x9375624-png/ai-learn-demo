export function makeAI({ beforeOutline, beforePoint } = {}) {
  const calls = { outline: 0, points: [] };
  return {
    calls,
    async outline({ title }) {
      calls.outline++;
      await beforeOutline?.();
      return {
        overview: title + "测试概述",
        objectives: ["理解基本概念"],
        adaptation: "面向初学者",
        prerequisites: [],
        estimatedMinutes: 20,
        points: [
          { id: "intro", title: "基础", targetLevel: "理解" },
          { id: "practice", title: "练习", targetLevel: "应用" },
        ],
      };
    },
    async point({ point }) {
      calls.points.push(point.id);
      await beforePoint?.(point.id);
      return {
        ...point,
        explanation: "核心概念解释",
        usage: "用于练习",
        keyPoints: ["整理思路"],
        examples: ["课堂练习"],
        misconceptions: ["注意概念差异"],
        assessmentCriteria: ["描述操作过程"],
      };
    },
  };
}

export function createTestAI({
  failPointOnce,
  beforeOutline,
  beforePoint,
} = {}) {
  let pendingFailure = failPointOnce === true ? "practice" : failPointOnce;
  return makeAI({
    beforeOutline,
    async beforePoint(id) {
      if (id === pendingFailure) {
        pendingFailure = null;
        throw new Error("fixture point failure");
      }
      await beforePoint?.(id);
    },
  });
}
