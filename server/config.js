import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

// Read an explicitly named external configuration into memory; never copy it into this project.
export function loadModelEnv(
  env = process.env,
  read = (path) => readFileSync(path, "utf8"),
) {
  let external = {};
  if (env.AI_LEARN_ENV_FILE) {
    try {
      external = parseEnv(read(env.AI_LEARN_ENV_FILE));
    } catch {
      throw new Error("无法读取指定的外部模型配置文件。");
    }
  }
  const source = { ...external, ...env };
  return {
    ...env,
    AI_LEARN_API_KEY:
      source.AI_LEARN_API_KEY ||
      source.OPENAI_API_KEY ||
      source.DEEPSEEK_API_KEY,
    AI_LEARN_BASE_URL:
      source.AI_LEARN_BASE_URL ||
      source.OPENAI_BASE_URL ||
      source.DEEPSEEK_BASE_URL,
    AI_LEARN_MODEL:
      source.AI_LEARN_MODEL || source.OPENAI_MODEL || source.DEEPSEEK_MODEL,
  };
}
