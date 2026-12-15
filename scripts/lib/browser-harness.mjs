import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { redactSecrets } from "./security.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function openBrowserSession({ cdp, outDir }) {
  const endpoint = new URL(cdp);
  const targetResponse = await fetch(new URL("/json/new?about:blank", endpoint), { method: "PUT" });
  if (!targetResponse.ok) throw new Error(`Unable to create a browser tab (${targetResponse.status})`);
  const target = await targetResponse.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Browser WebSocket connection timed out")), 10000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("Browser WebSocket connection failed")); };
  });
  const pending = new Map();
  const runtimeErrors = [];
  let nextId = 0;
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      runtimeErrors.push(redactSecrets(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || "exception"));
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
      runtimeErrors.push(redactSecrets((message.params.args || []).map((arg) => arg.value || arg.description).join(" ")));
    }
    if (!message.id) return;
    const handler = pending.get(message.id);
    pending.delete(message.id);
    if (!handler) return;
    if (message.error) handler.reject(new Error(redactSecrets(`${message.error.code}: ${message.error.message}`)));
    else handler.resolve(message.result);
  };
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method}: browser response timed out`));
      }, 45000);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(redactSecrets(result.exceptionDetails.exception?.description || result.exceptionDetails.text));
    return result.result.value;
  }
  async function waitFor(expression, label, timeout = 60000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evaluate(expression).catch(() => false)) return;
      await sleep(250);
    }
    throw new Error(`timeout: ${label}`);
  }
  if (outDir) await mkdir(outDir, { recursive: true });
  async function capture(name, options = {}) {
    await sleep(options.settleMs ?? 1000);
    const shot = await send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
      ...(options.clip ? { clip: options.clip } : {}),
    });
    if (!outDir) throw new Error("An output directory is required for screenshots");
    const output = outDir instanceof URL ? new URL(`${name}.png`, outDir) : path.join(outDir, `${name}.png`);
    await writeFile(output, Buffer.from(shot.data, "base64"));
  }
  async function close() {
    ws.close();
    await fetch(new URL(`/json/close/${target.id}`, endpoint)).catch(() => {});
  }
  await send("Page.enable");
  await send("Runtime.enable");
  return { send, evaluate, waitFor, capture, close, runtimeErrors, sleep };
}
