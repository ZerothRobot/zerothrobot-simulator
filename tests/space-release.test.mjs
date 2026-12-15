import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assertPushPreconditions,
  defaultSpaceUrl,
  directoryDiff,
  parseReleaseArgs,
  redactSecrets,
  runRelease,
  safeRemoteUrl,
  spaceApiUrl,
  syncDirectory,
  waitForSpace,
} from "../scripts/lib/space-release.mjs";
import { redactPaths } from "../scripts/lib/security.mjs";

const sourceRemote = "https://github.com/example/simulator.git";
const spaceRemote = "https://huggingface.co/spaces/example/simulator";
const sourceSha = "a".repeat(40);
const oldSpaceSha = "b".repeat(40);
const newSpaceSha = "c".repeat(40);

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "space-release-test-"));
  const source = path.join(root, "source");
  const space = path.join(root, "zerothrobot-simulator-space");
  const build = path.join(source, "dist-space");
  await mkdir(build, { recursive: true });
  await mkdir(path.join(space, ".git"), { recursive: true });
  const files = {
    "index.html": "<html><script src=\"assets/app.js\"></script></html>",
    ".gitattributes": "*.gz filter=lfs diff=lfs merge=lfs -text\n",
    "fonts/fonts.css": "/* fonts */",
    "brand/zeroth-mark-cyan.png": "image",
    "policies/bridge/motion/bridge-motion-int8.onnx.gz": "gzip",
  };
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(build, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  await writeFile(path.join(space, "index.html"), "old");
  await writeFile(path.join(space, "stale.js"), "stale");
  await writeFile(path.join(space, ".git", "config"), "preserve");
  return { root, source, space, build };
}

function options(push = false) {
  return { ...parseReleaseArgs([]), push };
}

test("发布参数默认预演并使用相对部署目录", () => {
  const parsed = parseReleaseArgs([]);
  assert.equal(parsed.push, false);
  assert.equal(parsed.spaceDir, "../zerothrobot-simulator-space");
  assert.equal(parsed.sourceBranch, "sim");
  assert.equal(parseReleaseArgs(["--push"]).push, true);
  assert.throws(() => parseReleaseArgs(["--timeout", "2"]), /timeout/);
  assert.throws(() => parseReleaseArgs(["--space-dir", "/absolute/space"]), /relative/);
  assert.throws(() => parseReleaseArgs(["--space-url", `https://example.com?token=${"hf_" + "x".repeat(20)}`]), /Credentials/);
});

test("远端URL推导与日志脱敏不包含凭据", () => {
  const fakeHf = `hf_${"x".repeat(24)}`;
  const fakeGithub = `ghp_${"y".repeat(24)}`;
  const output = redactSecrets(`https://user:credential@example.com/repo ${fakeHf} ${fakeGithub} Authorization: Bearer ${fakeHf}`);
  assert.ok(!output.includes(fakeHf));
  assert.ok(!output.includes(fakeGithub));
  assert.ok(!output.includes("user:credential"));
  assert.equal(safeRemoteUrl("https://user:credential@huggingface.co/spaces/example/simulator"), "https://huggingface.co/spaces/example/simulator");
  // 本机源码仓库是 SSH 远端：折算成 https 只用于校验，不改变推送方式。
  assert.equal(safeRemoteUrl("git@github.com:example/simulator.git"), "https://github.com/example/simulator.git");
  assert.equal(safeRemoteUrl("ssh://git@github.com/example/simulator.git"), "https://github.com/example/simulator.git");
  assert.equal(spaceApiUrl(spaceRemote), "https://huggingface.co/api/spaces/example/simulator");
  assert.equal(defaultSpaceUrl(spaceRemote), "https://example-simulator.static.hf.space/");
  assert.equal(redactPaths("failed at /workspace/source/scripts/check.mjs", ["/workspace/source"]), "failed at ./scripts/check.mjs");
  const windowsRoot = ["C:", "workspace", "source"].join("\\");
  assert.equal(redactPaths(`imported by ${windowsRoot.replaceAll("\\", "/")}/node_modules/package.js`, [windowsRoot]), "imported by ./node_modules/package.js");
  assert.equal(redactPaths(`warning ${windowsRoot}\\node_modules\\package.js`, []), "warning [local-path]");
  assert.equal(redactPaths(`imported by ${windowsRoot}\\node_modules\\package.js`, [`${windowsRoot}\\`]), `imported by ./node_modules\\package.js`);
});

test("推送前拒绝脏工作区，预演允许检查未提交改动", () => {
  assert.doesNotThrow(() => assertPushPreconditions({ push: false, sourceStatus: "M file", spaceStatus: "M file" }));
  assert.throws(() => assertPushPreconditions({ push: true, sourceStatus: "M file", spaceStatus: "" }), /Source worktree/);
  assert.throws(() => assertPushPreconditions({ push: true, sourceStatus: "", spaceStatus: "M file" }), /Space worktree/);
});

test("部署目录必须独立，Space必须位于预期分支", async () => {
  await assert.rejects(runRelease({ ...options(), spaceDir: "nested" }, {
    sourceRoot: "/workspace/source",
    git: async () => { throw new Error("git should not run"); },
  }), /independent sibling clone/);
  const { source } = await fixture();
  await assert.rejects(runRelease(options(), {
    sourceRoot: source,
    git: async (cwd, args) => {
      if (args[0] === "branch") return cwd === source ? "sim" : "feature";
      throw new Error("unexpected git command");
    },
  }), /Expected Space branch/);
});

test("目录同步只更新构建产物并保留部署仓库元数据", async () => {
  const { source, space, build } = await fixture();
  const before = await directoryDiff(build, space);
  assert.deepEqual(before.deleted, ["stale.js"]);
  assert.ok(before.changed.includes("index.html"));
  await syncDirectory(build, space);
  const after = await directoryDiff(build, space);
  assert.deepEqual(after, { added: [], changed: [], deleted: [] });
  assert.equal(await readFile(path.join(space, ".git", "config"), "utf8"), "preserve");
  assert.equal(await readFile(path.join(space, "index.html"), "utf8"), await readFile(path.join(build, "index.html"), "utf8"));
  assert.ok(source);
});

test("预演执行检查但不改部署目录也不调用推送", async () => {
  const { source, space } = await fixture();
  const calls = [];
  let checked = 0;
  const git = async (cwd, args) => {
    calls.push(args);
    if (args[0] === "branch") return cwd === source ? "sim\n" : "main\n";
    if (args[0] === "status") return cwd === source ? "M local-change\n" : "";
    if (args[0] === "remote") return cwd === source ? sourceRemote : spaceRemote;
    if (args[0] === "rev-parse") return cwd === source ? sourceSha : oldSpaceSha;
    throw new Error(`unexpected git command: ${args.join(" ")}`);
  };
  const result = await runRelease(options(false), { sourceRoot: source, git, check: async () => { checked += 1; }, log: () => {} });
  assert.equal(checked, 1);
  assert.equal(result.pushed, false);
  assert.equal(await readFile(path.join(space, "index.html"), "utf8"), "old");
  assert.ok(!calls.some((args) => args[0] === "push"));
});

test("显式推送按源码、部署提交、Space、上线等待、线上回归的顺序执行", async () => {
  const { source, space } = await fixture();
  const calls = [];
  const stages = [];
  let committed = false;
  const git = async (cwd, args) => {
    calls.push({ cwd, args });
    if (args[0] === "branch") return cwd === source ? "sim" : "main";
    if (args[0] === "status") return "";
    if (args[0] === "remote") return cwd === source ? sourceRemote : spaceRemote;
    if (args[0] === "rev-parse") return cwd === source ? sourceSha : (committed ? newSpaceSha : oldSpaceSha);
    if (args[0] === "push") { stages.push(cwd === source ? "source-push" : "space-push"); return ""; }
    if (args[0] === "add") return "";
    if (args[0] === "diff") return "index.html";
    if (args[0] === "commit") { committed = true; stages.push("space-commit"); return ""; }
    throw new Error(`unexpected git command: ${args.join(" ")}`);
  };
  const result = await runRelease(options(true), {
    sourceRoot: source,
    git,
    assertCdp: async () => { stages.push("cdp"); },
    check: async () => { stages.push("check"); },
    waitForSpace: async ({ expectedSha }) => { assert.equal(expectedSha, newSpaceSha); stages.push("running"); },
    verifyBrowser: async () => { stages.push("browser"); },
    log: () => {},
  });
  assert.equal(result.pushed, true);
  assert.equal(result.spaceSha, newSpaceSha);
  assert.deepEqual(stages, ["cdp", "check", "source-push", "space-commit", "space-push", "running", "browser"]);
  assert.equal(await readFile(path.join(space, "index.html"), "utf8"), await readFile(path.join(source, "dist-space", "index.html"), "utf8"));
});

test("上线等待只接受目标提交进入RUNNING", async () => {
  const states = [
    { sha: newSpaceSha, runtime: { stage: "BUILDING" } },
    { sha: newSpaceSha, runtime: { stage: "RUNNING" } },
  ];
  let calls = 0;
  const result = await waitForSpace({
    remote: spaceRemote,
    expectedSha: newSpaceSha,
    timeoutMs: 1000,
    fetchImpl: async () => new Response(JSON.stringify(states[calls++]), { status: 200 }),
    sleepImpl: async () => {},
    log: () => {},
  });
  assert.equal(result.runtime.stage, "RUNNING");
  assert.equal(calls, 2);
});
