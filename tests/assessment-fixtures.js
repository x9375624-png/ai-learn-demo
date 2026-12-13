import { makeAI } from "./fixtures.js";

export function makeAssessmentAI(overrides = {}) {
  return {
    ...makeAI(),
    async question({ point }) {
      return { question: `如何用自己的话说明${point.title}？` };
    },
    async evaluate({ action, answer }) {
      return {
        judgment: /部分|partial/i.test(answer) ? "partial" : "independent",
        feedback: "已记录这次回答。",
        nextQuestion: "能举一个具体例子吗？",
        hint: "请从你想解决的问题入手。",
        misconception: action === "unknown" ? null : "练习时应区分概念。",
      };
    },
    async report({ course, turns }) {
      return {
        summary: "以下为本次作答的观察。",
        pointResults: course.points.map((point) => ({
          pointId: point.id,
          comment: "本次作答记录。",
          recommendation: "回到知识点复习并练习。",
          evidenceTurnIds: turns
            .filter(
              (turn) => turn.pointId === point.id && turn.role === "learner",
            )
            .map((turn) => turn.id),
        })),
      };
    },
    ...overrides,
  };
}
