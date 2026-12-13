import { useState } from "react";
import { api } from "../../api/client";
import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import { Box, T, Button, Resource, PageHead, ErrorBox } from "../../ui";
const stages = [
  ["outlining", "整理课程大纲"],
  ["generating_points", "逐个生成知识点"],
  ["validating", "校验内容并保存"],
];
export default function GenerationPage({ id }) {
  const resource = useResource(`/jobs/${id}`, { poll: true });
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function retry() {
    setBusy(true);
    try {
      await api(`/jobs/${id}/retry`, { method: "POST" });
      resource.reload();
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHead title="学习内容生成中" />
      <Resource resource={resource}>
        {({ job }) => (
          <Box ui="generation-layout">
            <Box ui="generation-panel">
              <Box ui="row between">
                <T ui="heading">
                  {job.status === "completed"
                    ? "学习内容已准备好"
                    : job.status === "failed"
                      ? "生成暂停，已保留进展"
                      : "正在为你整理学习内容"}
                </T>
              </Box>
              <T ui="progress-number">
                {job.completedCount}
                <T ui="muted"> / {job.totalCount || "…"}</T>
              </T>
              <T ui="muted">已保存的知识点</T>
              <Box ui="progress-track">
                <Box
                  ui="progress-fill"
                  style={{
                    width: `${job.totalCount ? Math.round((job.completedCount / job.totalCount) * 100) : 0}%`,
                  }}
                />
              </Box>
              <Box ui="stage-list">
                {stages.map(([key, label], i) => (
                  <Box
                    key={key}
                    ui={`stage-row ${job.stage === key ? "current" : ""}`}
                  >
                    <T ui="stage-index">{i + 1}</T>
                    <T>{label}</T>
                  </Box>
                ))}
              </Box>
              <ErrorBox message={error || job.error} />
              <Box ui="actions">
                <Button
                  variant="quiet"
                  onPress={() => navigate(`/topics/${job.topicId}`)}
                >
                  主题信息与管理
                </Button>
                {job.status === "failed" && job.canRetry && (
                  <Button busy={busy} onPress={retry}>
                    从检查点继续
                  </Button>
                )}
                {job.status === "completed" && (
                  <Button onPress={() => navigate(`/topics/${job.topicId}`)}>
                    查看学习主题
                  </Button>
                )}
                <Button variant="quiet" onPress={() => navigate("/topics")}>
                  返回主题列表
                </Button>
              </Box>
            </Box>
          </Box>
        )}
      </Resource>
    </>
  );
}
