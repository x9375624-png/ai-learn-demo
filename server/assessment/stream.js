import { syncKey } from "./store.js";

export function assessmentStream(req, res, store, worker, id) {
  res.set({ "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  let previous;
  let cursor = null;
  let heartbeatAt = Date.now();
  const send = (event, value) => res.write(`event: ${event}\ndata: ${JSON.stringify({ sessionId: id, ...value })}\n\n`);
  function tick() {
    if (res.writableLength > 512 * 1024) return res.end();
    if (!req.isSessionCurrent()) {
      send("unavailable", { status: 401 });
      return res.end();
    }
    const state = store.readRevision.get(id, req.user.id);
    if (!state) {
      send("unavailable", { status: 404 });
      return res.end();
    }
    const key = syncKey(state);
    if (key.some((value, i) => value !== previous?.[i])) {
      previous = key;
      send("snapshot", { assessment: store.state(id, req.user.id) });
    }
    const running = state.job_status === "running" && worker.getDraft(state.current_job_id);
    const draft = running && running.attempt === state.job_attempt ? running : null;
    if (!draft && cursor) {
      send("reset", { id: cursor.id, attempt: cursor.attempt });
      cursor = null;
    }
    if (draft) {
      const { id: messageId, attempt, pointId, kind, text } = draft;
      if (cursor?.id !== messageId || cursor.attempt !== attempt) {
        cursor = { id: messageId, attempt, offset: 0, seq: 0 };
        send("start", { id: messageId, attempt, pointId, kind, revision: state.revision });
      }
      if (text.length > cursor.offset) {
        send("delta", { id: messageId, attempt, seq: ++cursor.seq, text: text.slice(cursor.offset) });
        cursor.offset = text.length;
      }
    }
    if (Date.now() - heartbeatAt > 12_000) {
      res.write(": heartbeat\n\n");
      heartbeatAt = Date.now();
    }
  }
  function sendUpdate() {
    try { tick(); }
    catch { res.end(); }
  }
  const timer = setInterval(sendUpdate, 120);
  timer.unref();
  res.once("close", () => clearInterval(timer));
  sendUpdate();
}
