import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redactPaths, redactSecrets } from "./security.mjs";

export { redactSecrets };

export const RELEASE_DEFAULTS = Object.freeze({
  sourceBranch: "sim",
  spaceBranch: "main",
  spaceDir: "../zerothrobot-simulator-space",
  cdp: "http://127.0.0.1:9222",
  out: ".screenshots/space-release",
  timeoutMs: 300_000,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// All user-visible command output passes through the shared redaction boundary.
export function parseReleaseArgs(argv) {
  const options = { ...RELEASE_DEFAULTS, push: false, help: false, spaceUrl: null };
  const valued = new Map([
    ["--source-branch", "sourceBranch"],
    ["--space-branch", "spaceBranch"],
    ["--space-dir", "spaceDir"],
    ["--space-url", "spaceUrl"],
    ["--cdp", "cdp"],
    ["--out", "out"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--push") { options.push = true; continue; }
    if (argument === "--help" || argument === "-h") { options.help = true; continue; }
    if (argument === "--timeout") {
      const seconds = Number(argv[++index]);
      if (!Number.isFinite(seconds) || seconds < 30 || seconds > 1800) throw new Error("--timeout must be between 30 and 1800 seconds");
      options.timeoutMs = seconds * 1000;
      continue;
    }
    const key = valued.get(argument);
    if (key) {
      const value = argv[++index];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      options[key] = value;
      continue;
    }
    throw new Error(`Unknown argument: ${redactSecrets(argument)}`);
  }
  for (const [key, value] of Object.entries(options)) {
    if (typeof value === "string" && /(?:\bhf_|\bgithub_pat_|\bgh[pousr]_)[A-Za-z0-9]/.test(value)) {
      throw new Error(`Credentials are not accepted in ${key}; use the system Git credential helper`);
    }
  }
  if (path.isAbsolute(options.spaceDir) || path.isAbsolute(options.out)) throw new Error("--space-dir and --out must be relative to the source repository");
  return options;
}

export function releaseHelp() {
  return [
    "Usage: node scripts/deploy-space.mjs [options]",
    "",
    "Default mode is a dry run: test, build, validate and compare without changing the deployment clone or pushing.",
    "",
    "Options:",
    "  --push                 Push source and Space, wait for RUNNING, then run live browser checks",
    "  --source-branch <name> Source branch (default: sim)",
    "  --space-branch <name>  Space branch (default: main)",
    "  --space-dir <path>     Deployment clone, relative to the source repository",
    "  --space-url <url>      Static Space URL (derived from the Space remote by default)",
    "  --cdp <url>            Chrome DevTools endpoint (default: http://127.0.0.1:9222)",
    "  --out <path>           Browser report directory, relative to the source repository",
    "  --timeout <seconds>    Space startup timeout, 30-1800 seconds",
    "  --help                 Show this help",
    "",
    "Credentials must come from the system Git credential helper, never command-line arguments.",
  ].join("\n");
}

export function safeRemoteUrl(value) {
  const text = String(value || "").trim();
  // 源码仓库常用 SSH 远端（git@github.com:owner/repo.git）：这里只把它折算成 https
  // 供 host / path 校验用，真正的推送仍由仓库自己配置的远端与凭据完成。
  const scp = text.match(/^(?:[\w.-]+@)?([\w.-]+\.[a-z]{2,}):(.+)$/i);
  if (scp) return `https://${scp[1]}/${scp[2].replace(/^\/+/, "")}`;
  const ssh = text.match(/^ssh:\/\/(?:[\w.-]+@)?([^/]+)(\/.*)$/i);
  if (ssh) return `https://${ssh[1]}${ssh[2]}`;
  if (!/^https?:\/\//i.test(text)) return redactSecrets(text);
  const url = new URL(text);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function spaceCoordinates(remote) {
  const url = new URL(safeRemoteUrl(remote));
  if (url.hostname !== "huggingface.co") throw new Error("Space origin must use https://huggingface.co/spaces/...");
  const match = url.pathname.match(/^\/spaces\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  if (!match) throw new Error("Space origin must use https://huggingface.co/spaces/<owner>/<name>");
  return { owner: match[1], name: match[2] };
}

export function spaceApiUrl(remote) {
  const { owner, name } = spaceCoordinates(remote);
  return `https://huggingface.co/api/spaces/${owner}/${name}`;
}

export function defaultSpaceUrl(remote) {
  const { owner, name } = spaceCoordinates(remote);
  const slug = (value) => value.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `https://${slug(owner)}-${slug(name)}.static.hf.space/`;
}

export function assertPushPreconditions({ push, sourceStatus, spaceStatus }) {
  if (!push) return;
  if (sourceStatus) throw new Error("Source worktree must be clean before --push");
  if (spaceStatus) throw new Error("Space worktree must be clean before --push");
}

async function listFiles(root, ignoreGit = true) {
  const files = [];
  async function visit(directory, relative = "") {
    const entries = await readdir(path.join(root, directory), { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (ignoreGit && !directory && entry.name === ".git") continue;
      const child = path.join(directory, entry.name);
      const posix = child.split(path.sep).join("/");
      if (entry.isDirectory()) await visit(child, posix);
      else if (entry.isFile()) files.push(posix);
      else throw new Error(`Unsupported filesystem entry in release input: ${posix}`);
    }
  }
  await visit("");
  return files;
}

async function digest(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

export async function directoryDiff(source, destination) {
  const sourceFiles = await listFiles(source, false);
  const destinationFiles = (await listFiles(destination)).filter((file) => !sourceFiles.includes(file));
  const added = [];
  const changed = [];
  for (const file of sourceFiles) {
    const target = path.join(destination, file);
    try {
      await stat(target);
      if (await digest(path.join(source, file)) !== await digest(target)) changed.push(file);
    } catch {
      added.push(file);
    }
  }
  return { added, changed, deleted: destinationFiles.sort() };
}

export async function syncDirectory(source, destination) {
  const diff = await directoryDiff(source, destination);
  for (const file of diff.deleted) await rm(path.join(destination, file), { force: true });
  for (const file of await listFiles(source, false)) {
    const target = path.join(destination, file);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(source, file), target, { force: true });
  }
  // Remove empty directories left by deleted generated assets, without touching .git.
  const directories = [];
  async function collect(directory, relative = "") {
    for (const entry of await readdir(path.join(destination, directory), { withFileTypes: true })) {
      if (!relative && entry.name === ".git") continue;
      if (!entry.isDirectory()) continue;
      const child = path.join(directory, entry.name);
      directories.push(child);
      await collect(child, path.join(relative, entry.name));
    }
  }
  if (diff.deleted.length) await collect("");
  directories.sort((a, b) => b.length - a.length);
  for (const directory of directories) {
    if ((await readdir(path.join(destination, directory))).length === 0) await rm(path.join(destination, directory), { recursive: true });
  }
  return diff;
}

export async function validateSpaceBuild(buildDir) {
  const required = [
    "index.html",
    ".gitattributes",
    "fonts/fonts.css",
    "brand/zeroth-mark-cyan.png",
    "policies/bridge/motion/bridge-motion-int8.onnx.gz",
  ];
  for (const file of required) {
    try {
      const info = await stat(path.join(buildDir, file));
      if (!info.isFile() || info.size === 0) throw new Error("empty");
    } catch {
      throw new Error(`Space build is missing a required file: ${file}`);
    }
  }
  const index = await readFile(path.join(buildDir, "index.html"), "utf8");
  if (/file:\/\/|(?:127\.0\.0\.1|localhost):\d+/i.test(index)) throw new Error("Space index.html contains a local development address");
}

export async function runCommand(command, args, { cwd, log = console.log, echo = true } = {}) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const output = redactPaths(redactSecrets(`${stdout}${stderr}`.trim()), [cwd]);
  if (echo && output) log(output);
  if (code !== 0) throw new Error(`${command} exited with code ${code}${output ? `: ${output}` : ""}`);
  return stdout.trim();
}

async function git(cwd, args, options = {}) {
  return runCommand("git", ["-C", cwd, ...args], options);
}

export async function waitForSpace({ remote, expectedSha, timeoutMs, fetchImpl = fetch, sleepImpl = sleep, log = console.log }) {
  const api = spaceApiUrl(remote);
  const deadline = Date.now() + timeoutMs;
  let previous = "";
  while (Date.now() < deadline) {
    const response = await fetchImpl(api, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Space status request failed (${response.status})`);
    const payload = await response.json();
    const stage = payload.runtime?.stage || "UNKNOWN";
    const sha = payload.sha || "unknown";
    const current = `${stage} ${sha.slice(0, 12)}`;
    if (current !== previous) { log(`Space status: ${current}`); previous = current; }
    if (sha === expectedSha && stage === "RUNNING") return payload;
    if (/ERROR|FAILED/.test(stage)) throw new Error(`Space entered ${stage}`);
    await sleepImpl(5000);
  }
  throw new Error("Timed out waiting for the expected Space commit to reach RUNNING");
}

async function assertCdpReady(cdp) {
  const url = new URL("/json/version", cdp).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Chrome DevTools endpoint is not ready");
}

export async function runRelease(options, hooks = {}) {
  const sourceRoot = hooks.sourceRoot || fileURLToPath(new URL("../../", import.meta.url));
  const spaceRoot = path.resolve(sourceRoot, options.spaceDir);
  const contains = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  if (spaceRoot === path.parse(spaceRoot).root || contains(sourceRoot, spaceRoot) || contains(spaceRoot, sourceRoot)) {
    throw new Error("Unsafe Space deployment directory: use an independent sibling clone");
  }
  const log = hooks.log || console.log;
  const command = hooks.command || runCommand;
  const gitCommand = hooks.git || ((cwd, args, commandOptions = {}) => command("git", ["-C", cwd, ...args], commandOptions));
  const branch = (await gitCommand(sourceRoot, ["branch", "--show-current"], { echo: false })).trim();
  if (branch !== options.sourceBranch) throw new Error(`Expected source branch ${options.sourceBranch}, current branch is ${branch || "detached HEAD"}`);
  const spaceBranch = (await gitCommand(spaceRoot, ["branch", "--show-current"], { echo: false })).trim();
  if (spaceBranch !== options.spaceBranch) throw new Error(`Expected Space branch ${options.spaceBranch}, current branch is ${spaceBranch || "detached HEAD"}`);
  const sourceStatus = await gitCommand(sourceRoot, ["status", "--porcelain"], { echo: false });
  const spaceStatus = await gitCommand(spaceRoot, ["status", "--porcelain"], { echo: false });
  assertPushPreconditions({ push: options.push, sourceStatus, spaceStatus });
  const sourceRemote = await gitCommand(sourceRoot, ["remote", "get-url", "origin"], { echo: false });
  const sourceUrl = new URL(safeRemoteUrl(sourceRemote));
  if (sourceUrl.hostname !== "github.com") throw new Error("Source origin must be a GitHub repository");
  const spaceRemote = await gitCommand(spaceRoot, ["remote", "get-url", "origin"], { echo: false });
  const { owner, name } = spaceCoordinates(spaceRemote);
  const sourceSha = await gitCommand(sourceRoot, ["rev-parse", "HEAD"], { echo: false });
  const spaceShaBefore = await gitCommand(spaceRoot, ["rev-parse", "HEAD"], { echo: false });
  const spaceUrl = options.spaceUrl ? new URL(options.spaceUrl).toString() : defaultSpaceUrl(spaceRemote);
  const parsedSpaceUrl = new URL(spaceUrl);
  if (parsedSpaceUrl.username || parsedSpaceUrl.password) throw new Error("Space URL must not contain credentials");
  log(`Mode: ${options.push ? "PUSH" : "DRY RUN"}`);
  log(`Source: ${options.sourceBranch}@${sourceSha.slice(0, 12)} (${sourceUrl.hostname})`);
  log(`Space: ${owner}/${name}@${spaceShaBefore.slice(0, 12)}`);
  if (options.push) await (hooks.assertCdp || assertCdpReady)(options.cdp);
  log("Running full check and Space build...");
  await (hooks.check || (() => command(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "check"], { cwd: sourceRoot, log })))();
  const buildDir = path.join(sourceRoot, "dist-space");
  await validateSpaceBuild(buildDir);
  const diff = await directoryDiff(buildDir, spaceRoot);
  log(`Deployment diff: ${diff.added.length} added, ${diff.changed.length} changed, ${diff.deleted.length} deleted`);
  if (!options.push) {
    log("Dry run complete: no deployment files were changed and nothing was pushed.");
    log(`Live browser target reserved for --push: ${spaceUrl}`);
    return { pushed: false, sourceSha, diff };
  }
  log(`Pushing source ${options.sourceBranch}...`);
  await gitCommand(sourceRoot, ["push", "origin", `HEAD:refs/heads/${options.sourceBranch}`], { log });
  await syncDirectory(buildDir, spaceRoot);
  await gitCommand(spaceRoot, ["add", "-A"], { echo: false });
  const staged = await gitCommand(spaceRoot, ["diff", "--cached", "--name-only"], { echo: false });
  if (staged) {
    await gitCommand(spaceRoot, ["commit", "-m", `deploy: source ${sourceSha.slice(0, 12)}`], { log });
  }
  const spaceSha = await gitCommand(spaceRoot, ["rev-parse", "HEAD"], { echo: false });
  log(`Pushing Space ${options.spaceBranch} at ${spaceSha.slice(0, 12)}...`);
  await gitCommand(spaceRoot, ["push", "origin", `HEAD:refs/heads/${options.spaceBranch}`], { log });
  await (hooks.waitForSpace || waitForSpace)({ remote: spaceRemote, expectedSha: spaceSha, timeoutMs: options.timeoutMs, log });
  log(`Live browser target: ${spaceUrl}`);
  const verifyScript = path.join(sourceRoot, "scripts", "verify-browser.mjs");
  await (hooks.verifyBrowser || (() => command(process.execPath, [verifyScript, "--url", spaceUrl, "--cdp", options.cdp, "--out", options.out], { cwd: sourceRoot, log })))();
  log(`Release verified: source ${sourceSha.slice(0, 12)}, Space ${spaceSha.slice(0, 12)}`);
  return { pushed: true, sourceSha, spaceSha, spaceUrl, diff };
}
