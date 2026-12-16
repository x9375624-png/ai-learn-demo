import { levels, masteryLabels } from "../../../shared/mastery";
import StartAssessment from "../assessment/StartAssessment";
import { navigate } from "../../navigation";
import { Box, Button, ErrorBox, Heading, Pill, T, dateText } from "../../ui";

function EvidenceLinks({ ids, assessment, label }) {
  return ids.map((id) => {
    const turn = assessment?.turns.find((item) => item.id === id);
    return turn ? <Box ui="evidence-item" key={id}>
      <T ui="evidence-quote">“{turn.content}”</T>
      <Button variant="text" onPress={() => navigate(`/assessments/${assessment.id}?evidence=${id}`)}>
        {label ?? "查看"}第 {turn.learnerRound} 轮原话
      </Button>
    </Box> : <T ui="small muted" key={id}>证据暂不可用</T>;
  });
}

function Attempt({ label, session, status, hintCount }) {
  return <Box ui="profile-card">
    <Heading level={3}>{label}</Heading>
    {!session ? <T ui="muted">原报告已不可用</T> : <>
      <T>{masteryLabels[status]} · 提示 {hintCount} 次</T>
      {!session.turns.length && <T ui="muted">没有作答，未计分</T>}
      <EvidenceLinks ids={session.turns.map(turn => turn.id)} assessment={session} />
    </>}
  </Box>;
}

export function MasteryReport({ retest, previous, hintCount, assessment, statistics, narrative, status, job, retry, busy }) {
  const review = (pointId) => navigate(`/learn/${assessment.topicId}?version=${assessment.courseVersionId}&point=${pointId}`);
  const title = (pointId) => statistics.pointResults.find((point) => point.pointId === pointId)?.title;
  return (
    <>
      <Box ui="report-summary">
        <Heading level={2}>{retest ? "单点复测 · " + title(retest.pointId) : "综合掌握度"}</Heading>
        <T ui="stat-number">{statistics.score === null ? "暂无有效测评" : `${statistics.score} 分`}</T>
        <T ui="lead">已测 {statistics.tested}/{statistics.total} 个知识点</T>
        <T ui="small muted">{assessment?.createdAt && dateText(assessment.createdAt)}{assessment?.endReason === "early" ? " · 提前结束" : ""}</T>
        <T ui="notice">画像仅描述本次作答表现。未测项不计分，长期保持尚未验证。</T>
      </Box>
      {retest && assessment && <Box ui="report-point">
        <Heading level={2}>两次作答对比</Heading>
        <T ui="small muted">提示次数包括主动请求、导师提示和反例引导。</T>
        <Box ui="retest-grid">
          <Attempt label="上次作答" session={previous && { ...previous, id: retest.assessmentId }}
            status={previous?.status} hintCount={previous?.hintCount} />
          <Attempt label="本次复测" session={{ id: assessment.id, turns: assessment.turns.filter(
            turn => turn.role === "learner" && turn.pointId === retest.pointId) }}
            status={statistics.pointResults[0].status} hintCount={hintCount} />
        </Box>
      </Box>}
      <Box ui="report-results">
        <Box ui="report-point"><Heading level={2}>知识点结论</Heading></Box>
        {statistics.pointResults.map((point) => {
          const reached = point.passedLevels.at(-1);
          return <Box ui="report-point" key={point.pointId}>
            <Box ui="row between"><Heading level={3}>{point.title}</Heading><Pill>{masteryLabels[point.status]}</Pill></Box>
            <T ui="muted">已达 {reached == null ? "—" : levels[reached]} · 目标 {levels[point.targetLevel]}</T>
            {!retest && <EvidenceLinks ids={point.evidenceTurnIds} assessment={assessment} />}
            {assessment?.canStartNew && status === "ready" && point.status !== "not_tested" &&
              point.evidenceTurnIds.length > 0 && <StartAssessment
                key={statistics.id} versionId={assessment.courseVersionId} label="只复测这个知识点"
                retest={{ assessmentId: assessment.id, reportId: statistics.id, pointId: point.pointId }}
              />}
            {assessment && <Button variant="quiet" onPress={() => review(point.pointId)}>复习这个知识点</Button>}
          </Box>;
        })}
      </Box>
      {status === "statisticsReady" && <Box ui="report-point" accessibilityRole="status"><T>正在根据原话生成认知画像与复习建议…</T></Box>}
      {status === "narrativeFailed" && <Box ui="report-point">
        <Heading level={2}>认知画像生成中断</Heading>
        <ErrorBox message={job?.error} />
        <Button busy={busy} onPress={retry}>重试生成画像与建议</Button>
      </Box>}
      {narrative && <>
        <Box ui="report-point">
          <Heading level={2}>认知画像</Heading>
          {!narrative.claims.length && <T ui="muted">本次尚无足以形成画像的作答证据。</T>}
          {narrative.claims.map((claim, index) => <Box ui="profile-card" key={index}>
            <Heading level={3}>{claim.title}</Heading>
            <T ui="small muted">{title(claim.pointId)}</T>
            <T>{claim.description}</T>
            <EvidenceLinks ids={claim.evidenceIds} assessment={assessment} />
          </Box>)}
        </Box>
        <Box ui="report-point">
          <Heading level={2}>误区诊断</Heading>
          {!narrative.diagnoses.length && <T ui="muted">本次未记录命中的已知误区。</T>}
          {narrative.diagnoses.map((item, index) => <Box ui="profile-card" key={index}>
            <Heading level={3}>{title(item.pointId)}</Heading><T>{item.description}</T>
            <T ui="small muted">{item.correctionIds.length ? "本次追问中取得纠正证据。" : "尚无足以确认纠正的证据。"}</T>
            <EvidenceLinks ids={item.evidenceIds} assessment={assessment} label="误区证据 · " />
            <EvidenceLinks ids={item.correctionIds.length ? item.correctionIds : item.followUpIds} assessment={assessment} label={item.correctionIds.length ? "纠正证据 · " : "后续作答 · "} />
          </Box>)}
        </Box>
        <Box ui="report-point">
          <Heading level={2}>下一步怎么复习</Heading>
          {narrative.suggestions.map((item, index) => <Box ui="profile-card" key={index}>
            <T>{item.action}</T>
            <EvidenceLinks ids={item.evidenceIds} assessment={assessment} />
            {assessment && <Button variant="quiet" onPress={() => review(item.pointId)}>前往 {title(item.pointId)} 复习</Button>}
          </Box>)}
        </Box>
      </>}
      {assessment?.canStartNew && <Box ui="actions"><Button onPress={() => navigate(`/topics/${assessment.topicId}/assessment?new=1`)}>重新测评</Button></Box>}
    </>
  );
}
