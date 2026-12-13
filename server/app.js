import express from "express";
import { fileURLToPath } from "node:url";
import { openStore } from "./db.js";
import { addAuth } from "./auth.js";
import { createModelAdapter } from "./ai.js";
import { startGenerationWorker } from "./jobs.js";
import { addTopics } from "./topics.js";
import { openAssessmentStore } from "./assessment/store.js";
import { startAssessmentWorker } from "./assessment/worker.js";
import { addAssessmentRoutes } from "./assessment/routes.js";
import { HttpError } from "./http.js";

const defaultDatabase = fileURLToPath(
  new URL("../data/ai-learn.db", import.meta.url),
);
const defaultDist = fileURLToPath(new URL("../dist/", import.meta.url));

export function createApp({
  env = process.env,
  dbPath = env.AI_LEARN_DB_PATH || defaultDatabase,
  ai = createModelAdapter({ env }),
  worker: workerOptions,
  assessmentWorker: assessmentWorkerOptions,
  legacyAssessments = false,
  distPath = defaultDist,
} = {}) {
  const app = express();
  const router = express.Router();
  const store = openStore(dbPath);
  const assessmentStore = openAssessmentStore(store);
  const worker = startGenerationWorker(store, ai, workerOptions);
  const assessmentWorker = startAssessmentWorker(
    assessmentStore,
    ai,
    assessmentWorkerOptions,
  );
  app.disable("x-powered-by");
  app.locals.store = store;
  app.locals.worker = worker;
  app.locals.assessmentWorker = assessmentWorker;
  let closing;
  app.locals.close = () => {
    app.locals.closeAssessmentStreams();
    return (closing ??= Promise.all([worker.stop(), assessmentWorker.stop()]).then(
      () => store.db.close(),
    ));
  };

  app.use("/api", router);
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const origin = req.get("Origin");
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      origin !== undefined &&
      origin !== `${req.protocol}://${req.get("Host")}`
    ) {
      return next(new HttpError(403, "拒绝跨来源写入请求。"));
    }
    next();
  });
  router.use(express.json({ limit: "32kb" }));
  router.get("/health", (_req, res) => {
    const configured =
      ai.configured ??
      (typeof ai.outline === "function" && typeof ai.point === "function");
    res.json({
      configured: Boolean(configured),
      provider: ai.provider ?? "injected",
    });
  });
  addAuth(router, store, { secure: env.AI_LEARN_SECURE_COOKIE === "1" });
  addTopics(router, store, worker, ai);
  app.locals.closeAssessmentStreams = addAssessmentRoutes(router, store, assessmentStore, assessmentWorker, {
    legacyAssessments,
  });
  router.use((_req, _res, next) => next(new HttpError(404, "接口不存在。")));

  if (distPath) {
    app.use(express.static(distPath));
    app.get("/{*path}", (req, res, next) => {
      if (!req.accepts("html")) return next();
      res.sendFile("index.html", { root: distPath }, (error) => {
        if (error?.status === 404) return next();
        if (error) return next(error);
      });
    });
  }
  app.use((_req, _res, next) => next(new HttpError(404, "找不到请求的内容。")));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError)
      return res.status(error.status).json({ error: error.message });
    if (error.type === "entity.parse.failed")
      return res.status(400).json({ error: "请求 JSON 格式无效。" });
    if (error.type === "entity.too.large")
      return res.status(413).json({ error: "请求内容过大。" });
    console.error("服务端请求处理失败。", error.code ?? error.name);
    res.status(500).json({ error: "服务暂时无法处理此请求，请重试。" });
  });
  queueMicrotask(worker.wake);
  queueMicrotask(assessmentWorker.wake);
  return app;
}
