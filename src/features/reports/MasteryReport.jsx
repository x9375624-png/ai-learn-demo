import { useState } from "react";
import { filters, retestQueue } from "../../../shared/retest";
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

function Queue({ assessment, statistics }) {
  const [selected, setSelected] = useState(Object.keys(filters));
  const queue = retestQueue(statistics, assessment, selected);
  const pointIds = queue.map(item => item.pointId);
  const toggle = key => setSelected(keys => keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key]);
  return <Box ui="report-point">
    <Heading level={2}>复测队列</Heading>
    <T ui="muted">符合任一条件就加入，按原报告顺序复测。已纠正的错因也计入，未测点除外。</T>
    <T ui="small muted">提示依赖按本次是否请求提示、收到导师提示或反例引导筛选。</T>
    <Box ui="row">
      {Object.entries(filters).map(([key, label]) => <Button key={key}
        variant={selected.includes(key) ? "primary" : "quiet"} aria-pressed={selected.includes(key)}
        onPress={() => toggle(key)}>{label}</Button>)}
    </Box>
    {queue.map(({ pointId, title, reasons, hints }, index) => <Box key={pointId}>
      <T>{index + 1}. {title}</T>
      <T ui="small muted">{reasons.map(key => filters[key]).join("、")} · 提示 {hints} 次</T>
    </Box>)}
    {queue.length ? <StartAssessment key={JSON.stringify(selected)} versionId={assessment.courseVersionId}
      label={"开始队列复测（" + queue.length + " 点）"}
      retest={{ assessmentId: assessment.id, reportId: statistics.id, filters: selected, pointIds }} />
      : <T ui="muted">{selected.length ? "没有符合条件的已测知识点" : "请至少选择一个条件"}</T>}
  </Box>;
}

export function MasteryReport({ retest, comparisons, previous, hintCount, assessment, statistics, narrative, status, job, retry, busy }) {
  const review = (pointId) => navigate(`/learn/${assessment.topicId}?version=${assessment.courseVersionId}&point=${pointId}`);
  const title = (pointId) => statistics.pointResults.find((point) => point.pointId === pointId)?.title;
  return (
    <>
      <Box ui="report-summary">
        <Heading level={2}>{comparisons ? "队列复测" : retest ? "单点复测 · " + title(retest.pointId) : "综合掌握度"}</Heading>
        <T ui="stat-number">{statistics.score === null ? "暂无有效测评" : `${statistics.score} 分`}</T>
        <T ui="lead">已测 {statistics.tested}/{statistics.total} 个知识点</T>
        <T ui="small muted">{assessment?.createdAt && dateText(assessment.createdAt)}{assessment?.endReason === "early" ? " · 提前结束" : ""}</T>
        <T ui="notice">画像仅描述本次作答表现。未测项不计分，长期保持尚未验证。</T>
      </Box>
      {assessment?.canStartNew && status === "ready" && statistics.tested > 0 &&
        <Queue key={statistics.id} assessment={assessment} statistics={statistics} />}
      {retest && assessment && <Box ui="report-point">
        <Heading level={2}>两次作答对比</Heading>
        <T ui="small muted">提示次数包括主动请求、导师提示和反例引导。</T>
        {(comparisons ?? [{ pointId: retest.pointId, previous, hintCount }]).map(item =>
          <Box key={item.pointId}>
            {comparisons && <Heading level={3}>{title(item.pointId)}</Heading>}
            <Box ui="retest-grid">
              <Attempt label="上次作答" session={item.previous && { ...item.previous, id: retest.assessmentId }}
                status={item.previous?.status} hintCount={item.previous?.hintCount} />
              <Attempt label="本次复测" session={{ id: assessment.id, turns: assessment.turns.filter(
                turn => turn.role === "learner" && turn.pointId === item.pointId) }}
                status={statistics.pointResults.find(p => p.pointId === item.pointId)?.status} hintCount={item.hintCount} />
            </Box>
          </Box>)}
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
