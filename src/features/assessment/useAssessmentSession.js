import { useEffect, useReducer, useState } from "react";
import { apiEvents } from "../../api/client";
import { updateTutorDraft } from "./tutorDraft";

function draftReducer(state, action) {
  if (action.type === "disconnect") return null;
  return updateTutorDraft(state, action.type, action.data);
}

export function useAssessmentSession(id, userId, enabled, update, reload) {
  const [connectionLost, setConnectionLost] = useState(false);
  const [draft, dispatch] = useReducer(draftReducer, null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer;
    let last;
    let reconnectDelay = 750;
    async function connect() {
      last = null;
      try {
        for await (const { type, data } of apiEvents(`/assessments/${id}/events`, controller.signal)) {
          if (controller.signal.aborted) return;
          const event = JSON.parse(data);
          if (event.sessionId !== id) continue;
          if (type === "unavailable") {
            reload();
            return;
          }
          if (type === "snapshot") {
            update({ assessment: event.assessment });
            setConnectionLost(false);
            reconnectDelay = 750;
            continue;
          }
          if (!["start", "delta", "reset"].includes(type)) continue;
          last = updateTutorDraft(last, type, event);
          dispatch({ type, data: event });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if ([401, 403, 404, 409].includes(error.status)) {
          reload();
          return;
        }
      }
      if (controller.signal.aborted) return;
      dispatch({ type: "disconnect" });
      setConnectionLost(true);
      timer = setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 5000);
    }
    connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, userId, enabled, update, reload]);
  return { draft, connectionLost };
}
