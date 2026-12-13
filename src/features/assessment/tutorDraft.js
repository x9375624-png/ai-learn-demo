export function updateTutorDraft(state, type, data) {
  const matches = state?.id === data.id && state?.sessionId === data.sessionId && state?.attempt === data.attempt;
  if (type === "start") return matches ? state : { ...data, text: "", seq: 0 };
  if (!matches) return state;
  if (type === "reset") return null;
  if (type !== "delta" || data.seq <= state.seq) return state;
  if (data.seq !== state.seq + 1) throw new Error("导师事件顺序中断，正在同步会话。");
  return { ...state, text: state.text + data.text, seq: data.seq };
}
