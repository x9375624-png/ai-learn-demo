import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import { Box, Button, Heading, PageHead, Resource, T } from "../../ui";
import StartAssessment from "./StartAssessment";
import { levels, targetIndex } from "../../../shared/mastery";

function AssessmentStartActions({ courseVersionId, userId }) {
  const active = useResource("/assessments/active?courseVersionId=" + encodeURIComponent(courseVersionId));
  return (
    <Resource resource={active}>
      {({ assessmentId }) => (
        <>
          {assessmentId && (
            <Button onPress={() => navigate("/assessments/" + assessmentId)}>继续测评</Button>
          )}
          <StartAssessment
            versionId={courseVersionId}
            userId={userId}
            reuseActive={!assessmentId}
            label={assessmentId ? "开始新测评" : "开始测评"}
            variant={assessmentId ? "quiet" : "primary"}
          />
        </>
      )}
    </Resource>
  );
}

export function AssessmentIntro({ id, fresh, userId }) {
  const resource = useResource("/topics/" + id);
  return (
    <Resource resource={resource}>
      {({ topic, course }) => course ? (
        <Box ui="assessment-intro">
          <PageHead title={fresh ? "准备重新测评" : "测评说明"} subtitle={topic.title} />
          <T>导师会根据回答追问遗漏的要点、用反例引导思考，或逐步提高问题难度。可以输入解释或多行代码，也可以选择“我不知道”。</T>
          <T ui="muted">对话结束后，你可以查看掌握图谱、认知画像和证据。提前结束会保留已作答的部分。</T>
          <Heading level={2}>本次覆盖</Heading>
          {course.points.map((point) => (
            <Box key={point.id} ui="evaluation-row">
              <T>{point.title}</T><T ui="accent">目标 {levels[targetIndex(point.targetLevel)]}</T>
            </Box>
          ))}
          <Box ui="actions">
            <Button variant="quiet" onPress={() => navigate("/learn/" + id)}>返回学习内容</Button>
            {fresh ? (
              <StartAssessment versionId={course.id} userId={userId} label="开始新测评" variant="primary" />
            ) : (
              <AssessmentStartActions courseVersionId={course.id} userId={userId} />
            )}
          </Box>
        </Box>
      ) : (
        <>
          <PageHead title="测评说明" subtitle={topic.title} />
          <T>课程发布后可以开始测评。</T>
          <Button variant="quiet" onPress={() => navigate("/topics/" + id)}>返回主题</Button>
        </>
      )}
    </Resource>
  );
}
