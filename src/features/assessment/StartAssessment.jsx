import { useEffect, useRef, useState } from "react";
import { api, requestId } from "../../api/client";
import { navigate } from "../../navigation";
import { Box, Button, ErrorBox } from "../../ui";
export default function StartAssessment({
  versionId,
  label = "开始测评",
  variant = "quiet",
  reuseActive = false,
  retest,
  userId,
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const storageKey = userId && `ai-learn:start:${userId}:${versionId}:${reuseActive}`;
  const command = useRef(null),
    lock = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  async function start() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    let saved;
    try { saved = storageKey && sessionStorage.getItem(storageKey); } catch { /* Storage is optional. */ }
    command.current ||= { courseVersionId: versionId, clientRequestId: saved || requestId(), reuseActive, retest };
    try { if (storageKey) sessionStorage.setItem(storageKey, command.current.clientRequestId); } catch { /* Storage is optional. */ }
    try {
      const { assessment } = await api("/assessments", {
        method: "POST",
        body: command.current,
      });
      if (!assessment?.id) throw new Error("未收到完整的测评会话，可以重试。");
      if (!alive.current) return;
      try { if (storageKey) sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
      navigate(`/assessments/${assessment.id}`);
    } catch (e) {
      if (e.status === 409) {
        command.current = null;
        try { if (storageKey) sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
      }
      if (alive.current) setError(e.message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <Box ui="start-assessment">
      <Button busy={busy} variant={variant} onPress={start}>
        {label}
      </Button>
      <ErrorBox message={error} retry={start} />
    </Box>
  );
}
