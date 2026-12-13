import { readSSE } from "../../shared/sse.js";

let activeIdentity = null;
export function setActiveIdentity(id) {
  activeIdentity = id;
}
async function request(path, options = {}) {
  const identityAtStart = activeIdentity;
  const privateRequest =
    path !== "/me" && !path.startsWith("/auth/") && path !== "/health";
  let response;
  try {
    response = await fetch(`/api${path}`, {
      credentials: "same-origin",
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(privateRequest && identityAtStart
          ? { "X-AI-Learn-Principal": identityAtStart }
          : {}),
        ...options.headers,
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new Error("无法连接服务，请检查后端是否正在运行后重试。");
  }
  const principal = response.headers.get("X-AI-Learn-User");
  function verifyIdentity() {
    if (
      privateRequest &&
      (identityAtStart !== activeIdentity ||
        (activeIdentity && principal && activeIdentity !== principal))
    ) {
      if (identityAtStart === activeIdentity)
        window.dispatchEvent(new Event("session-changed"));
      const error = new Error("账号已在另一个页面切换，正在重新读取会话。");
      error.status = 409;
      throw error;
    }
  }
  verifyIdentity();
  return { response, identityAtStart, verifyIdentity };
}

export async function api(path, options) {
  const { response, verifyIdentity } = await request(path, options);
  let result;
  try {
    result = await response.json();
  } catch {
    if (response.ok) throw new Error("未收到完整的服务响应，可以重试。");
    result = {};
  }
  verifyIdentity();
  if (!response.ok) {
    if (response.status === 401 && path !== "/me" && !path.startsWith("/auth/"))
      window.dispatchEvent(new Event("session-expired"));
    const error = new Error(
      result.error || `请求失败（${response.status}），请重试。`,
    );
    error.status = response.status;
    throw error;
  }
  return result;
}
export async function* apiEvents(path, signal) {
  const { response, identityAtStart } = await request(path, { signal, headers: { Accept: "text/event-stream" } });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = new Error("无法订阅测评会话。");
    error.status = response.status;
    throw error;
  }
  for await (const event of readSSE(response.body)) {
    if (signal.aborted || identityAtStart !== activeIdentity) return;
    yield event;
  }
}

export const requestId = () => crypto.randomUUID();
