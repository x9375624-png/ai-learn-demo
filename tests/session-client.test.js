import test from "node:test";
import assert from "node:assert/strict";
import { api, setActiveIdentity } from "../src/api/client.js";

test("private responses from a changed cookie identity are discarded before content is read", async () => {
  const original = globalThis.fetch;
  globalThis.window = new EventTarget();
  let read = false,
    events = 0;
  window.addEventListener("session-changed", () => events++);
  setActiveIdentity("alice");
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.headers["X-AI-Learn-Principal"], "alice");
    return {
      ok: true,
      headers: new Headers({ "X-AI-Learn-User": "bob" }),
      async json() {
        read = true;
        return { private: "bob-data" };
      },
    };
  };
  try {
    await assert.rejects(api("/assessments"), /账号已/);
    assert.equal(read, false);
    assert.equal(events, 1);
  } finally {
    globalThis.fetch = original;
    setActiveIdentity(null);
    delete globalThis.window;
  }
});

test("an in-flight private response cannot update a newly authenticated account", async () => {
  const original = globalThis.fetch;
  globalThis.window = new EventTarget();
  let release;
  setActiveIdentity("alice");
  globalThis.fetch = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  try {
    const pending = api("/assessments");
    setActiveIdentity("bob");
    release({
      ok: true,
      headers: new Headers({ "X-AI-Learn-User": "alice" }),
      async json() {
        return { private: "alice-data" };
      },
    });
    await assert.rejects(pending, /账号已/);
  } finally {
    globalThis.fetch = original;
    setActiveIdentity(null);
    delete globalThis.window;
  }
});
