import { maxAnswerLength } from "../shared/learning-chat.js";

// Optional provider-side constraints complement (never replace) business validation.
const text = (maxLength) => ({ type: "string", minLength: 1, maxLength });
const list = (maxLength = 500, minItems = 1) => ({
  type: "array",
  items: text(maxLength),
  minItems,
  maxItems: 12,
});
const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const head = {
  id: { ...text(60), pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]*$" },
  title: text(150),
  targetLevel: text(80),
};
const question = { ...text(500), pattern: "^[^?？]+[？?]$" };

export function outputSchema(operation, input) {
  if (operation === "outline")
    return object({
      overview: text(1600),
      objectives: list(),
      adaptation: text(1200),
      prerequisites: list(500, 0),
      estimatedMinutes: { type: "integer", minimum: 1, maximum: 600 },
      points: { type: "array", items: object(head), minItems: 2, maxItems: 8 },
    });
  if (operation === "point")
    return object({
      id: { type: "string", const: input.point.id },
      title: { type: "string", const: input.point.title },
      targetLevel: { type: "string", const: input.point.targetLevel },
      explanation: text(3500),
      usage: text(2200),
      keyPoints: list(),
      examples: list(1600),
      misconceptions: list(),
      assessmentCriteria: list(),
    });
  if (operation === "assessRound") {
    const indices = { type: "array", items: { type: "integer", minimum: 0 }, maxItems: 12 };
    return object({
      correctness: { type: "string", enum: ["correct", "partial", "incorrect"] },
      covered: indices, missing: indices, misconceptions: indices, resolvedMisconceptions: indices,
      rationale: text(500),
    });
  }
  if (operation === "narrative") {
    const evidence = { type: "array", items: text(128), maxItems: 7 };
    const pointId = text(60);
    const items = (properties) => ({ type: "array", items: object(properties), minItems: 1, maxItems: 24 });
    return object({
      claims: items({ pointId, title: text(80), description: text(500), evidenceIds: evidence }),
      suggestions: items({ pointId, action: text(500), evidenceIds: evidence }),
    });
  }
  if (operation === "learning_chat") return object({ answer: text(maxAnswerLength) });
  if (operation === "question") return object({ question });
  if (operation === "evaluate")
    return object({
      judgment: {
        type: "string",
        enum: ["independent", "assisted", "partial", "needs_review"],
      },
      feedback: text(1000),
      nextQuestion: question,
      hint: text(500),
      misconception: { anyOf: [text(500), { type: "null" }] },
    });
  if (operation === "report")
    return object({
      pointResults: {
        type: "array",
        minItems: input.course.points.length,
        maxItems: input.course.points.length,
        items: {
          oneOf: input.course.points.map((point) => {
            const allowed = input.turns
              .filter((t) => t.pointId === point.id && t.role === "learner")
              .map((t) => t.id);
            const tested =
              input.evaluations.find((e) => e.pointId === point.id)
                ?.coverage === "tested";
            return object({
              pointId: { type: "string", const: point.id },
              comment: text(1000),
              recommendation: text(700),
              evidenceTurnIds: {
                type: "array",
                minItems: tested ? 1 : 0,
                maxItems: allowed.length,
                items: allowed.length
                  ? { type: "string", enum: allowed }
                  : { type: "string" },
              },
            });
          }),
        },
      },
    });
  throw new Error("未知模型输出操作。");
}
