import { useState } from "react";
import { api } from "../../api/client";
import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import {
  Box,
  T,
  Button,
  Pill,
  Resource,
  Heading,
  ErrorBox,
  dateText,
} from "../../ui";
export default function TopicDetail({ id }) {
  const resource = useResource(`/topics/${id}`);
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    try {
      await api(`/topics/${id}`, { method: "DELETE" });
      navigate("/topics");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Resource resource={resource}>
      {({ topic, course, canDelete, readingPointId }) => (
        <Box ui="detail-panel">
          <Box ui="detail-heading">
            <Heading>{topic.title}</Heading>
            <Box ui="meta-row">
              <Pill>适合 {topic.audience}</Pill>
              {course && (
                <>
                  <T ui="small muted">{course.points.length} 个知识点</T>
                  <T ui="small muted">约 {course.estimatedMinutes} 分钟</T>
                </>
              )}
            </Box>
            <T ui="lead">
              {course?.overview ||
                "课程尚未发布，已生成内容会保留在后台检查点中。"}
            </T>
          </Box>
          {course && (
            <Box ui="detail-columns">
              <Box ui="goals">
                <Heading level={2}>学完后，你能够</Heading>
                {course.objectives.map((v, i) => (
                  <Box ui="bullet-row" key={i}>
                    <T ui="accent">{String(i + 1).padStart(2, "0")}</T>
                    <T>{v}</T>
                  </Box>
                ))}
              </Box>
              <Box ui="adaptation">
                <Heading level={2}>为谁设计</Heading>
                <T>{course.adaptation}</T>
                <Heading level={2}>学习前的准备</Heading>
                {course.prerequisites.map((v, i) => (
                  <T ui="muted" key={i}>
                    {v}
                  </T>
                ))}
              </Box>
            </Box>
          )}
          <Box ui="detail-footer">
            <Box ui="actions">
              {course ? (
                <Button
                  onPress={() =>
                    navigate(
                      `/learn/${id}${readingPointId ? `?point=${readingPointId}` : ""}`,
                    )
                  }
                >
                  {readingPointId ? "继续学习" : "开始学习"}
                </Button>
              ) : (
                <Button onPress={() => navigate(`/jobs/${topic.jobId}`)}>
                  查看生成进度
                </Button>
              )}
              <Button variant="quiet" onPress={() => navigate("/topics")}>
                返回列表
              </Button>
              {course && <Button variant="quiet" onPress={() => navigate("/topics/" + id + "/assessment")}>开始测评</Button>}
            </Box>
            <T ui="small muted">创建于 {dateText(topic.createdAt)}</T>
            {canDelete && (
              <Button variant="danger-text" onPress={() => setConfirm(true)}>
                删除主题
              </Button>
            )}
          </Box>
          {confirm && (
            <Box ui="delete-confirm" accessibilityRole="alert">
              <T ui="heading">确认删除这个主题？</T>
              <T>主题将从团队列表移除，已有个人测评与课程快照继续保留。</T>
              <Box ui="actions">
                <Button busy={busy} variant="danger" onPress={remove}>
                  确认删除
                </Button>
                <Button variant="quiet" onPress={() => setConfirm(false)}>
                  取消
                </Button>
              </Box>
            </Box>
          )}
          <ErrorBox message={error} />
        </Box>
      )}
    </Resource>
  );
}
