export function redactSecrets(value) {
  return String(value ?? "")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@")
    .replace(/\bhf_[A-Za-z0-9]+\b/g, "[redacted-hf-token]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, "[redacted-github-token]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]+\b/g, "[redacted-github-token]")
    .replace(/([?&](?:access_)?token=)[^&\s]+/gi, "$1[redacted]")
    .replace(/(authorization\s*:\s*)(?:bearer\s+)?[^\s,]+/gi, "$1[redacted]");
}

export function redactPaths(value, roots = []) {
  let output = String(value ?? "");
  const candidates = roots
    .filter((root) => typeof root === "string" && root.length > 3)
    .flatMap((root) => [root, root.replaceAll("\\", "/"), root.replaceAll("/", "\\")])
    .sort((a, b) => b.length - a.length);
  for (const root of new Set(candidates)) output = output.split(root).join(/[\\/]$/.test(root) ? "./" : ".");
  return output
    .replace(/(^|[^A-Za-z0-9])(?:[A-Za-z]:[\\/]|\\\\)[^\s"']+/g, "$1[local-path]")
    .replace(/(^|[\s("'])\/(?:home|Users|private|var|tmp)\/[^\s"')]+/g, "$1[local-path]");
}
