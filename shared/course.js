export class ValidationError extends Error {}

function string(value, label, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new ValidationError(`${label}必须为 1–${max} 字的文本。`);
  }
  return value.trim();
}

function list(value, label, { min = 1, max = 12, length = 500 } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new ValidationError(`${label}必须包含 ${min}–${max} 条内容。`);
  }
  return value.map((item) => string(item, label, length));
}

function pointHead(point) {
  const id = string(point?.id, "知识点 ID", 60);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id))
    throw new ValidationError("知识点 ID 格式无效。");
  return {
    id,
    title: string(point?.title, "知识点标题", 150),
    targetLevel: string(point?.targetLevel, "目标层级", 80),
  };
}

export function validateOutline(outline) {
  const { estimatedMinutes, points } = outline ?? {};
  if (
    !Number.isInteger(estimatedMinutes) ||
    estimatedMinutes < 1 ||
    estimatedMinutes > 600
  ) {
    throw new ValidationError("预计学习时长必须为 1–600 分钟的整数。");
  }
  if (!Array.isArray(points) || points.length < 2 || points.length > 8) {
    throw new ValidationError("课程需要 2–8 个知识点。");
  }
  const heads = points.map(pointHead);
  if (new Set(heads.map((p) => p.id)).size !== heads.length)
    throw new ValidationError("知识点 ID 必须唯一。");
  return {
    overview: string(outline.overview, "概述", 1600),
    objectives: list(outline.objectives, "学习目标"),
    adaptation: string(outline.adaptation, "受众适配", 1200),
    prerequisites: list(outline.prerequisites, "先修知识", { min: 0 }),
    estimatedMinutes,
    points: heads,
  };
}

export function validatePoint(point, expected) {
  const head = pointHead(point);
  if (head.id !== expected.id || point.id !== expected.id)
    throw new ValidationError("模型返回了不匹配的知识点 ID。");
  return {
    ...head,
    explanation: string(point.explanation, "知识点讲解", 3500),
    usage: string(point.usage, "用法", 2200),
    keyPoints: list(point.keyPoints, "要点"),
    examples: list(point.examples, "例子", { length: 1600 }),
    misconceptions: list(point.misconceptions, "常见误区"),
    assessmentCriteria: list(point.assessmentCriteria, "掌握标准"),
  };
}
