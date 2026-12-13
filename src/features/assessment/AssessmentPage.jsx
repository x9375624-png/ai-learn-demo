import { useEffect, useRef, useState } from "react";
import { api, requestId } from "../../api/client";
import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import {
  Box,
  T,
  Button,
  Field,
  Resource,
  PageHead,
  ErrorBox,
  Pill,
} from "../../ui";
import { judgments, statuses } from "./labels";
import { MasteryMap } from "./MasteryMap";
import { useAssessmentSession } from "./useAssessmentSession";
import { levels } from "../../../shared/mastery";

const correctness = { correct: "正确", partial: "部分正确", incorrect: "答错或未作答" };
const decisions = { levelup: "升阶", probe: "追问遗漏", counter: "反例引导", hint: "提示与简化问题", explain: "讲解并结束", conclude: "结束当前知识点" };

function EvaluationCard({ event }) {
  return (
    <Box ui="evaluation-card">
      <T ui="heading small">{correctness[event.correctness]} · {levels[event.level]} · {decisions[event.nextAction]}</T>
      <T>{event.rationale}</T>
      {event.coveredDetails.length > 0 && <T ui="small">已覆盖 {event.coveredDetails.join("、")}</T>}
      {event.missingDetails.length > 0 && <T ui="small">遗漏 {event.missingDetails.join("、")}</T>}
      {event.misconceptionDetails.length > 0 && <T ui="small">命中误区 {event.misconceptionDetails.join("、")}</T>}
    </Box>
  );
}

function Conversation({ assessment, selectedEvidence, tutorDraft, showEvaluation }) {
  const [following, setFollowing] = useState(!selectedEvidence);
  const scroll = useRef(null);
  const visibleDraft = assessment.processing && tutorDraft &&
    !assessment.turns.some((turn) => turn.id === tutorDraft.id) ? tutorDraft : null;
  const turns = visibleDraft ? [...assessment.turns, { ...visibleDraft, role: "assistant", content: visibleDraft.text }] : assessment.turns;
  const eventByTurn = new Map((assessment.evaluationEvents ?? []).map((event) => [event.learnerTurnId, event]));
  const target = selectedEvidence && assessment.turns.find((turn) => turn.id === selectedEvidence);
  const context = target && assessment.turns.findLast((turn) =>
    turn.role === "assistant" && turn.kind === "question" && turn.pointId === target.pointId && turn.turnNo < target.turnNo);
  useEffect(() => {
    if (following && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [following, assessment.turns.length, visibleDraft?.text.length]);
  useEffect(() => {
    if (selectedEvidence) setFollowing(false);
  }, [selectedEvidence]);
  useEffect(() => {
    if (selectedEvidence)
      document
        .getElementById(`turn-${selectedEvidence}`)
        ?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [selectedEvidence, assessment.turns.length]);
  return (
    <>
    <div ref={scroll} data-ui="conversation" role="region" aria-label="测评对话记录" onScroll={(event) => {
      const el = event.currentTarget;
      setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
    }}>
      {turns.map((turn) => (
        <Box
          nativeID={`turn-${turn.id}`}
          key={turn.id}
          ui={`turn ${turn.role === "learner" ? "learner-turn" : ""} ${selectedEvidence === turn.id || context?.id === turn.id ? "evidence-selected" : ""}`}
        >
          <Box ui="row between">
            <T ui="turn-label">
              {turn.role === "learner"
                ? `你的回答 / 第 ${turn.learnerRound ?? turn.turnNo} 轮`
                : turn.kind === "hint"
                  ? "AI 提示"
                  : turn.kind === "feedback"
                    ? "AI 反馈"
                    : "AI 提问"}
            </T>
            {turn.role === "learner" && turn.hintLevel > 0 && <T ui="small muted">已使用提示</T>}
          </Box>
          <T ui="turn-content">{turn.content || "导师正在回复…"}</T>
          {(showEvaluation || selectedEvidence === turn.id) && eventByTurn.has(turn.id) && <EvaluationCard event={eventByTurn.get(turn.id)} />}
        </Box>
      ))}
    </div>
    {!following && <Button variant="text" onPress={() => setFollowing(true)}>回到最新消息</Button>}
    </>
  );
}

function loadPending(key) {
  try { return JSON.parse(sessionStorage.getItem(key)); }
  catch { return null; }
}

function SessionContent({ resource, assessment, params, userId, tutorDraft, connectionLost }) {
  const key = `ai-learn:draft:${userId}:${assessment.id}`;
  const [draft, setDraft] = useState(() => { try { return sessionStorage.getItem(key) || ""; } catch { return ""; } });
  useEffect(() => {
    try {
      if (draft) sessionStorage.setItem(key, draft);
      else sessionStorage.removeItem(key);
    } catch {
      /* Saving a draft is optional when browser storage is unavailable. */
    }
  }, [key, draft]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false);
  const commandKey = key + ":command";
  const [initialCommand] = useState(() => loadPending(commandKey));
  const pending = useRef(initialCommand);
  const wasActive = useRef(assessment.status === "active");
  const [showEvaluation, setShowEvaluation] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(Boolean(pending.current));
  function remember(command) {
    pending.current = command;
    setUnconfirmed(Boolean(command));
    try {
      if (command) sessionStorage.setItem(commandKey, JSON.stringify(command));
      else sessionStorage.removeItem(commandKey);
    } catch { /* The server still deduplicates the current request. */ }
  }
  useEffect(() => {
    if (!assessment.lastCommandId || assessment.lastCommandId !== pending.current?.body.clientRequestId) return;
    if (pending.current.body.action === "answer") setDraft("");
    remember(null);
    setError("");
  }, [assessment.lastCommandId]);
  useEffect(() => {
    if (wasActive.current && assessment.mastery && assessment.status !== "active" && !params.has("evidence"))
      navigate(`/reports/${assessment.id}`);
  }, [assessment.id, assessment.mastery, assessment.status, params]);
  const lock = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const blocked = busy || assessment.processing || Boolean(assessment.error) || connectionLost;
  async function send(action, retry = false) {
    if (lock.current || (!retry && (blocked || unconfirmed))) return;
    if (!retry && action === "answer" && !draft.trim()) {
      setError("请先写下你的回答，也可以选择“我不知道”。");
      return;
    }
    if (!retry)
      remember({
        endpoint: action === "finish" ? "finish" : "answers",
        body: {
          clientRequestId: requestId(),
          expectedRevision: assessment.revision,
          ...(action === "finish"
            ? {}
            : { content: action === "answer" ? draft : "", action }),
        },
      });
    if (!pending.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const command = pending.current;
      const result = await api(
        `/assessments/${assessment.id}/${command.endpoint}`,
        { method: "POST", body: command.body },
      );
      if (!result.assessment?.id) throw new Error("未收到完整的测评会话，可以重试。");
      if (!alive.current) return;
      if (command.body.action === "answer") setDraft("");
      remember(null);
      setConfirm(false);
      resource.update(result);
      if (command.endpoint === "finish") navigate(`/reports/${assessment.id}`);
    } catch (e) {
      if (!alive.current) return;
      if (!pending.current) return;
      setError(e.message);
      if (e.status === 409 || e.status === 400) {
        remember(null);
        if (e.status === 409) resource.reload();
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function resume() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = await api(`/assessments/${assessment.id}/retry`, {
        method: "POST",
        body: {},
      });
      if (!result.assessment?.id) throw new Error("未收到完整的测评会话，可以重试。");
      if (alive.current) {
        resource.update(result);
        setError("");
      }
    } catch (e) {
      if (alive.current) setError(e.message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const total = assessment.evaluations.length;
  const tested = assessment.evaluations.filter(
    (e) => e.coverage === "tested",
  ).length;
  return (
    <>
      <PageHead
        title="用对话检查理解"
        subtitle={assessment.topicTitle}
      >
        {assessment.status === "active" && !assessment.mastery ? (
          <Button
            variant="text"
            disabled={blocked || unconfirmed}
            onPress={() => setConfirm(true)}
          >
            提前结束
          </Button>
        ) : assessment.status !== "active" && (
          <Button onPress={() => navigate(`/reports/${assessment.id}`)}>
            查看报告
          </Button>
        )}
      </PageHead>
      <Box ui={`assessment-layout ${assessment.mastery ? "mastery-layout" : ""}`}>
        <Box ui="assessment-sidebar">
          {assessment.mastery ? <>
          <MasteryMap assessment={assessment} />
          {assessment.status === "active" && <Button variant="quiet" disabled={blocked || unconfirmed} onPress={() => setConfirm(true)}>提前结束</Button>}
          </> : <>
          <T ui="heading">本次进展</T>
          <T ui="muted">
            已覆盖 {tested} / {total} 个知识点
          </T>
          <Pill>{statuses[assessment.status]}</Pill>
          {assessment.evaluations.map((e, i) => (
            <Box
              key={e.pointId}
              ui={`evaluation-row ${e.pointId === assessment.currentPointId ? "current-evaluation" : ""}`}
            >
              <T ui="small">
                知识点 {i + 1}
                {e.pointId === assessment.currentPointId &&
                assessment.status === "active"
                  ? " / 当前"
                  : ""}
              </T>
              <T ui="small muted">
                {judgments[e.judgment] || judgments.untested}
              </T>
            </Box>
          ))}
          </>}
        </Box>
        <Box ui="assessment-main">
          {assessment.mastery && <label data-ui="evaluation-toggle"><input type="checkbox" checked={showEvaluation} onChange={(event) => setShowEvaluation(event.target.checked)} /> 显示评估过程</label>}
          <Conversation
            assessment={assessment}
            tutorDraft={tutorDraft}
            showEvaluation={showEvaluation}
            selectedEvidence={params.get("evidence")}
          />
          {assessment.processing && (
            <Box ui="processing" accessibilityRole="status">
              <T ui="accent">
                {assessment.status === "finishing"
                  ? "正在整理报告与回答证据…"
                  : tutorDraft || assessment.processingPhase === "tutor" ? "导师正在回复…" : "AI 正在分析并准备下一步…"}
              </T>
            </Box>
          )}
          {connectionLost && <T ui="notice" accessibilityRole="status">连接中断，正在同步已保存的会话…</T>}
          <ErrorBox
            message={error || (!busy && unconfirmed ? "上一操作尚未收到确认。可用同一请求重试。" : "")}
            retry={!busy && unconfirmed && !connectionLost ? () => send(null, true) : undefined}
          />
          <ErrorBox
            message={assessment.error}
            retry={assessment.canRetry ? resume : undefined}
          />
          {assessment.status === "active" && (
            <Box ui="answer-composer">
              {assessment.hintLevel > 0 && <T ui="muted small">已使用 {assessment.hintLevel} 级提示</T>}
              {assessment.mastery ? <label data-ui="field answer-field"><span data-ui="field-label">你的回答</span>
                <textarea data-ui="input textarea answer-textarea" aria-label="你的回答"
                  value={draft} maxLength={4000} disabled={blocked || unconfirmed}
                  placeholder="Enter 换行，Ctrl/Cmd + Enter 发送"
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                      event.preventDefault();
                      if (draft.trim()) void send("answer");
                    }
                  }} />
              </label> : <Field
                label="你的回答"
                value={draft}
                onChange={(v) => {
                  setDraft(v);
                  pending.current = null;
                }}
                multiline
                placeholder="用自己的话解释，也可以输入代码文本…"
                editable={!blocked && !unconfirmed}
                maxLength={4000}
              />}
              <Box ui="actions">
                <Button
                  busy={busy}
                  disabled={blocked || unconfirmed || !draft.trim()}
                  onPress={() => send("answer")}
                >
                  提交回答
                </Button>
                <Button
                  variant="quiet"
                  disabled={blocked || unconfirmed || assessment.hintLevel >= 2}
                  onPress={() => send("hint")}
                >
                  需要提示
                </Button>
                <Button
                  variant="text"
                  disabled={blocked || unconfirmed}
                  onPress={() => send("unknown")}
                >
                  我不知道
                </Button>
              </Box>
            </Box>
          )}
          {confirm && (
            <Box ui="finish-confirm" accessibilityRole="alert">
              <T ui="heading">提前结束本次测评？</T>
              <T>报告仅使用已有回答。尚未覆盖的知识点会标为“未测”。</T>
              <Box ui="actions">
                <Button busy={busy} disabled={blocked || unconfirmed} onPress={() => send("finish")}>
                  结束并生成报告
                </Button>
                <Button variant="quiet" onPress={() => setConfirm(false)}>
                  继续测评
                </Button>
              </Box>
            </Box>
          )}
        </Box>
      </Box>
    </>
  );
}
export default function AssessmentPage({ id, params, userId }) {
  const resource = useResource(`/assessments/${id}`, { poll: true });
  const { draft, connectionLost } = useAssessmentSession(id, userId, Boolean(resource.data?.assessment?.mastery), resource.update, resource.reload);
  return (
    <Resource resource={resource}>
      {({ assessment }) => (
        <SessionContent
          key={assessment.id}
          resource={resource}
          assessment={assessment}
          params={params}
          userId={userId}
          tutorDraft={draft}
          connectionLost={connectionLost}
        />
      )}
    </Resource>
  );
}
