import { useEffect, useRef, useState } from "react";
import { api, setActiveIdentity } from "./client";
import { navigate } from "../navigation";

function clearDrafts(userId) {
  if (!userId) return;
  try {
    const prefix = `ai-learn:draft:${userId}:`;
    for (const key of Object.keys(sessionStorage))
      if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch {
    /* Browser storage can be disabled. */
  }
}

export function useAuthSession() {
  const [user, setUser] = useState(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const current = useRef(null),
    sequence = useRef(0),
    channel = useRef(null);
  function apply(next) {
    const previous = current.current;
    if (previous?.id !== next?.id) {
      clearDrafts(previous?.id);
      if (previous) navigate("/topics");
    }
    current.current = next;
    setActiveIdentity(next?.id || null);
    setUser(next);
  }
  async function refresh(clearFirst = false) {
    const revision = ++sequence.current;
    if (clearFirst) {
      clearDrafts(current.current?.id);
      setActiveIdentity(null);
      setUser(null);
      setLoading(true);
    }
    try {
      const result = await api("/me");
      if (revision === sequence.current) {
        apply(result.user);
        setError("");
      }
    } catch (e) {
      if (revision !== sequence.current) return;
      if (e.status === 401) { apply(null); setError(''); }
      else { setError(e.message); }
    } finally {
      if (revision === sequence.current) setLoading(false);
    }
  }
  function announce() {
    if (channel.current) channel.current.postMessage("identity-changed");
    else {
      try {
        localStorage.setItem("ai-learn:identity-changed", crypto.randomUUID());
      } catch {}
    }
  }
  useEffect(() => {
    refresh();
    const invalidate = () => refresh(true);
    const focus = () => refresh(false);
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("ai-learn:identity");
      channel.current.onmessage = invalidate;
    }
    const storage = (e) => {
      if (e.key === "ai-learn:identity-changed") invalidate();
    };
    window.addEventListener("session-expired", invalidate);
    window.addEventListener("session-changed", invalidate);
    window.addEventListener("storage", storage);
    window.addEventListener("focus", focus);
    return () => {
      sequence.current++;
      channel.current?.close();
      window.removeEventListener("session-expired", invalidate);
      window.removeEventListener("session-changed", invalidate);
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", focus);
    };
  }, []);
  return {
    user,
    loading,
    error,
    refresh: () => refresh(false),
    onUser(next) {
      sequence.current++;
      apply(next);
      setError("");
      setLoading(false);
      navigate("/topics");
      announce();
    },
    async logout() {
      try {
        await api("/auth/logout", { method: "POST" });
        sequence.current++;
        apply(null);
        setError("");
        announce();
      } catch (e) {
        setError(e.message);
      }
    },
  };
}
