import { useRef, useState } from "react";
import { api, requestId } from "../../api/client";
import { navigate } from "../../navigation";
import { Box, Field, Button, ErrorBox, PageHead } from "../../ui";
export default function CreateTopic() {
  const [title, setTitle] = useState(""),
    [audience, setAudience] = useState(""),
    [requirements, setRequirements] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const command = useRef(null),
    lock = useRef(false);
  function edit(set) {
    return (v) => {
      set(v);
      command.current = null;
    };
  }
  async function submit() {
    if (lock.current) return;
    if (!title.trim() || !audience.trim()) {
      setError("请填写学习主题和学习对象。");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    command.current ||= {
      title: title.trim(),
      audience: audience.trim(),
      requirements: requirements.trim(),
      clientRequestId: requestId(),
    };
    try {
      const result = await api("/topics", {
        method: "POST",
        body: command.current,
      });
      navigate(`/jobs/${result.jobId}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <>
      <PageHead
        title="创建学习主题"
      />
      <Box ui="create-layout">
        <Box ui="form-panel">
          <Field
            label="学习主题"
            value={title}
            onChange={edit(setTitle)}
            maxLength={160}
            placeholder="例如：JavaScript 闭包"
          />
          <Field
            label="学习对象"
            value={audience}
            onChange={edit(setAudience)}
            maxLength={240}
            placeholder="例如：学过 JavaScript 基础的本科生"
          />
          <Field
            label="补充要求（选填）"
            value={requirements}
            onChange={edit(setRequirements)}
            maxLength={2000}
            multiline
            placeholder="希望多一些实际示例，或重点讲清哪些问题…"
          />
          <ErrorBox message={error} />
          <Box ui="actions">
            <Button busy={busy} onPress={submit}>
              开始生成
            </Button>
            <Button variant="quiet" onPress={() => navigate("/topics")}>
              返回列表
            </Button>
          </Box>
        </Box>
      </Box>
    </>
  );
}
