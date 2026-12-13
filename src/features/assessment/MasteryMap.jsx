import { levels, masteryLabels } from "../../../shared/mastery";
import { Box, Heading, T } from "../../ui";

export function MasteryMap({ assessment }) {
  const { mastery, learnerRound, currentPointId, status } = assessment;
  const completed = mastery.filter((point) => ["mastered", "partial", "not_mastered"].includes(point.status)).length;
  const mastered = mastery.filter((point) => point.status === "mastered").length;
  return (
    <>
      <Heading level={2}>掌握图谱</Heading>
      <T ui="muted small">已完成 {completed}/{mastery.length} · 已掌握 {mastered} · 已答 {learnerRound} 轮</T>
      {mastery.map((point) => (
        <Box ui={`evaluation-row mastery-row ${point.pointId === currentPointId && status === "active" ? "current-evaluation" : ""}`} key={point.pointId}>
          <Box ui="row between">
            <T>{point.title}</T><T ui="small muted">{masteryLabels[point.status]}</T>
          </Box>
          <Box ui="level-markers">
            {levels.map((level, index) => {
              const passed = point.passedLevels.includes(index);
              const current = point.currentLevel === index;
              const target = point.targetLevel === index;
              return <T key={level} ui={`level-marker ${passed ? "level-passed" : ""} ${current ? "level-current" : ""} ${target ? "level-target" : ""}`} accessibilityLabel={[level, passed && "已通过", current && "当前", target && "目标"].filter(Boolean).join("，")}>
                {level}{passed ? " ✓" : current ? " ●" : ""}{target ? " ·目标" : ""}
              </T>;
            })}
          </Box>
        </Box>
      ))}
    </>
  );
}
