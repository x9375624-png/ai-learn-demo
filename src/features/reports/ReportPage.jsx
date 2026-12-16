import { useState } from "react";
import { api } from "../../api/client";
import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import {
  Box,
  T,
  Button,
  Resource,
  PageHead,
  Pill,
  Heading,
  ErrorBox,
} from "../../ui";
import { judgments } from "../assessment/labels";
import StartAssessment from "../assessment/StartAssessment";
import { MasteryReport } from "./MasteryReport";
function MisconceptionHistory({ items = [], assessment, id }) {
  if (!items.length) return null;
  return (
    <Box ui="misconception-history">
      <Heading level={3}>误解与后续回答</Heading>
      {items.map((item, index) => (
        <Box ui="misconception-item" key={index}>
          <T>{item.description}</T>
          <T ui="small muted">
            {item.status === "correction_unverified"
              ? "后续同点作答通过，是否纠正这项误解尚未单独确认。"
              : "尚未取得足以确认纠正的后续回答证据。"}
          </T>
          {[
            ...item.observedTurnIds.map((turnId) => ({
              turnId,
              label: "误解出现时",
            })),
            ...item.correctionTurnIds.map((turnId) => ({
              turnId,
              label: "后续作答",
            })),
          ].map(({ turnId, label }) => {
            const turn = assessment?.turns.find((t) => t.id === turnId);
            return (
              <Box ui="evidence-item" key={`${label}-${turnId}`}>
                <T ui="evidence-quote">
                  {turn ? `“${turn.content}”` : "正在读取回答…"}
                </T>
                <Button
                  variant="text"
                  onPress={() =>
                    navigate(`/assessments/${id}?evidence=${turnId}`)
                  }
                >
                  {label} / 第 {turn?.turnNo ?? "…"} 轮
                </Button>
              </Box>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}
export default function ReportPage({ id }) {
  const resource = useResource(`/assessments/${id}/report`, { poll: true });
  const session = useResource(`/assessments/${id}`);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function retry(narrativeOnly = false) {
    setBusy(true);
    try {
      await api(`/assessments/${id}/${narrativeOnly ? "report/narrative" : "retry"}`, { method: "POST", body: {} });
      resource.reload();
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const assessment = session.data?.assessment;
  return (
    <>
      <PageHead
        title="本次学习报告"
        subtitle={assessment?.topicTitle}
      >
        <Button variant="quiet" onPress={() => navigate(`/assessments/${id}`)}>
          查看完整对话
        </Button>
      </PageHead>
      <ErrorBox message={error} />
      {resource.data && <ErrorBox message={session.error} retry={session.reload} />}
      <Resource resource={resource}>
        {({ report, job, statistics, status, retest, comparisons, previous, hintCount }) =>
          statistics ? <MasteryReport retest={retest} comparisons={comparisons} previous={previous} hintCount={hintCount} assessment={assessment} statistics={statistics} narrative={report?.narrative} status={status} job={job} busy={busy} retry={() => retry(true)} /> : !report ? (
            <Box ui="empty">
              <T ui="heading">
                {job?.status === "failed" ? "报告生成暂停" : "正在整理回答证据"}
              </T>
              <T ui="muted">对话已保存，可以稍后查看。</T>
              <ErrorBox message={job?.error} />
              {job?.status === "failed" && (
                <Button busy={busy} onPress={() => retry()}>
                  重试生成报告
                </Button>
              )}
              {!job && (
                <Button onPress={() => navigate(`/assessments/${id}`)}>
                  返回测评
                </Button>
              )}
            </Box>
          ) : (
            <>
              <Box ui="report-summary">
                <Heading level={2}>从这次回答中看到什么</Heading>
                <T ui="lead">{report.summary}</T>
                <Box ui="report-stats">
                  {[
                    "independent",
                    "assisted",
                    "partial",
                    "needs_review",
                    "untested",
                  ].map((j) => (
                    <Box key={j} ui="report-stat">
                      <T ui="stat-number">
                        {
                          report.pointResults.filter((p) => p.judgment === j)
                            .length
                        }
                      </T>
                      <T ui="small muted">{judgments[j]}</T>
                    </Box>
                  ))}
                </Box>
                <T ui="notice">
                  {report.retentionNotice ||
                    "本报告仅反映本次回答，尚未验证长期保持。"}
                </T>
              </Box>
              <Box ui="report-results">
                {report.pointResults.map((p, i) => (
                  <Box ui="report-point" key={p.pointId}>
                    <Box ui="row between">
                      <Heading level={2}>
                        {String(i + 1).padStart(2, "0")}　{p.title}
                      </Heading>
                      <Pill>{judgments[p.judgment]}</Pill>
                    </Box>
                    <T>{p.comment}</T>
                    <MisconceptionHistory
                      items={p.misconceptions}
                      assessment={assessment}
                      id={id}
                    />
                    {p.evidenceTurnIds.length ? (
                      <Box ui="evidence-links">
                        {p.evidenceTurnIds.map((turnId) => {
                          const turn = assessment?.turns.find(
                            (t) => t.id === turnId,
                          );
                          return (
                            <Box ui="evidence-item" key={turnId}>
                              <T ui="evidence-quote">
                                {turn ? `“${turn.content}”` : "读取回答证据…"}
                              </T>
                              <Button
                                variant="text"
                                onPress={() =>
                                  navigate(
                                    `/assessments/${id}?evidence=${turnId}`,
                                  )
                                }
                              >
                                查看回答第 {turn?.turnNo ?? "…"} 轮
                              </Button>
                            </Box>
                          );
                        })}
                      </Box>
                    ) : (
                      <T ui="small muted">尚无回答证据，不能据此判断是否会。</T>
                    )}
                    <T ui="muted">复习建议：{p.recommendation}</T>
                    {assessment && (
                      <Button
                        variant="quiet"
                        onPress={() =>
                          navigate(
                            `/learn/${assessment.topicId}?version=${report.courseVersionId}&point=${p.pointId}`,
                          )
                        }
                      >
                        复习这个知识点
                      </Button>
                    )}
                  </Box>
                ))}
              </Box>
              <Box ui="actions">
                {assessment && assessment.canStartNew !== false && (
                  <StartAssessment
                    versionId={report.courseVersionId}
                    label="重新测评"
                    variant="primary"
                  />
                )}
              </Box>
            </>
          )
        }
      </Resource>
    </>
  );
}
