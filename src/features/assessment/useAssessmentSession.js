import { useEffect, useReducer, useState } from "react";
import { api, apiEvents } from "../../api/client";
import { updateTutorDraft } from "./tutorDraft";

function draftReducer(state, action) {
  if (action.type === "disconnect") return null;
  return updateTutorDraft(state, action.type, action.data);
}

export function useAssessmentSession(id, userId, assessment, update, reload) {
  const current = assessment?.id === id && assessment.status !== "completed";
  const enabled = current && Boolean(assessment.mastery);
  const [connected, setConnected] = useState(false);
  const key = JSON.stringify(assessment?.sync);
  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const path = `/assessments/${id}`;
    const delay = enabled && connected ? 15000 : 2000;
    let timer;
    async function check() {
      try {
        const version = key && await api(path + "/revision", { signal });
        if (!signal.aborted && (!version || JSON.stringify(version.sync) !== key)) {
          const result = await api(path, { signal });
          if (!signal.aborted) update(result);
        }
      } catch (error) {
        if (!signal.aborted && [401, 403, 404, 409].includes(error.status)) reload();
      } finally {
        if (!signal.aborted) timer = setTimeout(check, delay);
      }
    }
    timer = setTimeout(check, delay);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, userId, current, enabled, connected, key, update, reload]);
  const [connectionLost, setConnectionLost] = useState(false);
  const [draft, dispatch] = useReducer(draftReducer, null);
  useEffect(() => {
    setConnected(false);
    setConnectionLost(false);
    dispatch({ type: "disconnect" });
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
            setConnected(true);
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
      setConnected(false);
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
