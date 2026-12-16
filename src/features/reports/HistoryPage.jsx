import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import { Box, T, Button, Resource, PageHead, Pill, ErrorBox, dateText } from "../../ui";
import { statuses } from "../assessment/labels";
export default function HistoryPage() {
  const resource = useResource("/assessments", { poll: true });
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const cancelButton = useRef(null);
  useEffect(() => {
    if (selected) cancelButton.current?.focus();
  }, [selected]);
  async function remove() {
    if (!selected || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await api(`/assessments/${selected}`, { method: "DELETE" });
      setSelected(null);
      resource.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <PageHead
        title="我的测评历史"
      />
      <Resource resource={resource}>
        {({ assessments }) =>
          !assessments.length ? (
            <Box ui="empty">
              <T ui="heading">还没有测评记录</T>
              <T ui="muted">先阅读一个主题，再用对话检查理解。</T>
              <Button onPress={() => navigate("/topics")}>选择学习主题</Button>
            </Box>
          ) : (
            <Box ui="history-list">
              {assessments.map((a) => (
                <Box ui="history-entry" nativeID={`history-${a.id}`} key={a.id}>
                <Box ui="history-row">
                  <Box ui="history-copy">
                    <T ui="card-title">{a.topicTitle}{a.queueSize ? ` · 复测队列 · ${a.queueSize} 个知识点` : a.retestTitle && ` · 单点复测 · ${a.retestTitle}`}</T>
                    <T ui="small muted">{dateText(a.createdAt)}</T>
                  </Box>
                  <Pill>{statuses[a.status]}</Pill>
                  <Button
                    variant="quiet"
                    disabled={busy}
                    onPress={() =>
                      navigate(
                        a.status === "active"
                          ? `/assessments/${a.id}`
                          : `/reports/${a.id}`,
                      )
                    }
                  >
                    {a.status === "active" ? "继续测评" : "查看报告"}
                  </Button>
                  <Button
                    variant="danger-text"
                    disabled={busy}
                    onPress={() => { setSelected(a.id); setError(""); }}
                  >
                    删除记录
                  </Button>
                </Box>
                {selected === a.id && (
                  <Box ui="delete-confirm history-delete-confirm" accessibilityRole="alert">
                    <T ui="heading">删除这次测评记录？</T>
                    <T>{a.topicTitle}{a.queueSize ? ` · 复测队列 · ${a.queueSize} 个知识点` : a.retestTitle && ` · 单点复测 · ${a.retestTitle}`} · {dateText(a.createdAt)}</T>
                    <T>删除后将无法继续这次测评或查看其对话和报告，课程主题不受影响。</T>
                    <ErrorBox message={error} />
                    <Box ui="actions">
                      <Button variant="danger" busy={busy} onPress={remove}>确认删除</Button>
                      <Button ref={cancelButton} variant="quiet" disabled={busy} onPress={() => { setSelected(null); setError(""); }}>取消</Button>
                    </Box>
                  </Box>
                )}
                </Box>
              ))}
            </Box>
          )
        }
      </Resource>
    </>
  );
}
