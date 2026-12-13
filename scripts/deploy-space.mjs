#!/usr/bin/env node

import { fileURLToPath, pathToFileURL } from "node:url";
import { parseReleaseArgs, redactSecrets, releaseHelp, runRelease } from "./lib/space-release.mjs";
import { redactPaths } from "./lib/security.mjs";

const sourceRoot = fileURLToPath(new URL("../", import.meta.url));

export async function main(argv = process.argv.slice(2)) {
  const options = parseReleaseArgs(argv);
  if (options.help) {
    console.log(releaseHelp());
    return null;
  }
  return runRelease(options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(`Space release failed: ${redactPaths(redactSecrets(error?.message || error), [sourceRoot])}`);
    process.exitCode = 1;
  }
}
