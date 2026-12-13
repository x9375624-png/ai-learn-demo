import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { Box, Button, ErrorBox, Field, Heading, T } from "../../ui";
import { maxHistoryTurns, maxQuestionLength } from "../../../shared/learning-chat";

const emptyChat = { turns: [], draft: "", pending: "", failed: "", error: "" };

export default function LearningChat({ topicId, versionId, point, sidebarVisible }) {
  const [chats, setChats] = useState(() => new Map());
  const [expanded, setExpanded] = useState(false);
  const requests = useRef(new Map());
  const transcript = useRef(null);
  const chat = chats.get(point.id) ?? emptyChat;

  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
    };
  }, []);

  useEffect(() => {
    const node = transcript.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [point.id, chat.turns, chat.pending, expanded, sidebarVisible]);

  function updateChat(pointId, update) {
    setChats((previous) =>
      new Map(previous).set(pointId, { ...(previous.get(pointId) ?? emptyChat), ...update }),
    );
  }

  async function send(question = chat.draft.trim()) {
    const pointId = point.id;
    if (!question || requests.current.has(pointId)) return;
    const controller = new AbortController();
    requests.current.set(pointId, controller);
    updateChat(pointId, { pending: question, draft: question, failed: "", error: "" });
    try {
      const { answer } = await api(
        `/topics/${topicId}/versions/${versionId}/learning-chat`,
        {
          method: "POST",
          signal: controller.signal,
          body: {
            pointId,
            question,
            history: chat.turns.slice(-maxHistoryTurns),
          },
        },
      );
      if (!controller.signal.aborted)
        updateChat(pointId, {
          pending: "",
          draft: "",
          turns: [...chat.turns, { question, answer }],
        });
    } catch (error) {
      if (!controller.signal.aborted)
        updateChat(pointId, { pending: "", failed: question, error: error.message });
    } finally {
      if (requests.current.get(pointId) === controller) requests.current.delete(pointId);
    }
  }

  return (
    <Box ui="learning-chat" nativeID="learning-chat">
      <Box ui="learning-chat-trigger">
        <Button
          aria-expanded={expanded}
          onPress={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起 AI 答疑" : "问 AI"}
        </Button>
      </Box>
      <Box ui={`learning-chat-panel${expanded ? " learning-chat-expanded" : ""}`}>
        <Box ui="learning-chat-header">
          <Heading level={2}>AI 答疑</Heading>
          <T ui="muted small">{point.title}</T>
        </Box>
        <div data-ui="learning-chat-transcript" ref={transcript} role="log" aria-label="答疑对话">
          {!chat.turns.length && !chat.pending && (
            <T ui="muted small">可以问「这个概念是什么意思？」或「能举个简单的例子吗？」</T>
          )}
          {chat.turns.map(({ question, answer }, index) => (
            <Box ui="learning-chat-turn" key={index}>
              <T ui="learning-chat-question">{question}</T>
              <T ui="learning-chat-answer">{answer}</T>
            </Box>
          ))}
          {chat.pending && (
            <Box ui="learning-chat-turn">
              <T ui="learning-chat-question">{chat.pending}</T>
              <T ui="muted small" accessibilityRole="status">AI 正在回答…</T>
            </Box>
          )}
        </div>
        <ErrorBox message={chat.error} retry={chat.failed ? () => send(chat.failed) : undefined} />
        <Box ui="learning-chat-compose">
          <Field
            label="向 AI 提问"
            hideLabel
            placeholder="输入关于当前知识点的问题"
            value={chat.draft}
            editable={!chat.pending}
            maxLength={maxQuestionLength}
            onChange={(draft) => updateChat(point.id, { draft, failed: "", error: "" })}
            onSubmitEditing={() => send()}
          />
          <Button onPress={() => send()} disabled={!chat.draft.trim() || Boolean(chat.pending)}>
            发送
          </Button>
        </Box>
      </Box>
    </Box>
  );
}
