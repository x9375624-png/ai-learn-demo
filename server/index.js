import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createApp } from "./app.js";
import { loadModelEnv } from "./config.js";

export { createApp } from "./app.js";

export function startServer({
  port = Number(process.env.PORT || 3020),
  host = process.env.HOST || "127.0.0.1",
  ...options
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new RangeError("端口配置无效。");
  const app = createApp({ env: loadModelEnv(), ...options });
  const server = app.listen(port, host, () =>
    console.log(`AI-Learn 已启动 http://${host}:${server.address().port}`),
  );
  return {
    server,
    app,
    async close() {
      await new Promise((resolveClose, reject) => {
        server.close((error) => (error ? reject(error) : resolveClose()));
        app.locals.closeAssessmentStreams();
      });
      await app.locals.close();
    },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const service = startServer();
  const stop = () =>
    service.close().catch(() => {
      process.exitCode = 1;
    });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
