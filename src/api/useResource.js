import { useCallback, useEffect, useState } from "react";
import { api } from "./client";
export function useResource(path, { poll = false } = {}) {
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState({ data: null, loading: true, error: "" });
  useEffect(() => {
    let alive = true,
      timer;
    setState({ data: null, loading: true, error: "" });
    async function run() {
      try {
        const data = await api(path);
        if (alive)
          setState((s) => ({
            data:
              (s.data?.assessment?.revision ?? -1) >
              (data.assessment?.revision ?? Infinity)
                ? s.data
                : data,
            loading: false,
            error: "",
          }));
      } catch (e) {
        if (alive)
          setState((s) => ({
            ...s,
            data: [401, 403, 404, 409].includes(e.status) ? null : s.data,
            loading: false,
            error: e.message,
          }));
      } finally {
        if (alive && poll) timer = setTimeout(run, 2000);
      }
    }
    run();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [path, refresh, poll]);
  return {
    ...state,
    reload: useCallback(() => setRefresh((n) => n + 1), []),
    update: useCallback(
      (data) => setState((current) =>
        (current.data?.assessment?.revision ?? -1) > (data.assessment?.revision ?? Infinity)
          ? current : { data, loading: false, error: "" }),
      [],
    ),
  };
}
