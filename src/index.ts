#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import semver from "semver";
import {
  PROJECT_DIR,
  readManifest,
  readLockfile,
  resolveInstalled,
  type Resolved,
} from "./resolve.js";
import { fetchLatest } from "./latest.js";

const server = new McpServer({ name: "installed-version-mcp", version: "0.1.0" });

function text(t: string) {
  return { content: [{ type: "text" as const, text: t }] };
}
function fail(t: string) {
  return { isError: true, content: [{ type: "text" as const, text: t }] };
}

function driftNote(installed: string | null, latest: string | null): string {
  if (!installed || !latest) return "";
  if (installed === latest) return "up-to-date with latest";
  const d = semver.valid(installed) && semver.valid(latest) ? semver.diff(installed, latest) : null;
  const gt = semver.valid(installed) && semver.valid(latest) && semver.gt(installed, latest);
  if (gt) return `ahead of registry latest (${latest})`;
  return `${d || "behind"} behind latest (${latest})`;
}

server.registerTool(
  "installed_version",
  {
    title: "Version actually installed in this project",
    description:
      "Report the EXACT version of a dependency that is installed in the current project right now — read from " +
      "node_modules (authoritative) or the lockfile — plus the range declared in package.json and, if online, how far " +
      "behind npm's latest it is. Reach for this BEFORE writing code against a library: the model's training blends many " +
      "versions and guesses APIs that don't exist in the installed one. Ground on THIS number instead. Set the project " +
      "with the projectDir arg or the INSTALLED_VERSION_PROJECT env var.",
    inputSchema: {
      package: z.string().describe("Dependency name to resolve, e.g. 'react', '@tanstack/react-query'."),
      projectDir: z
        .string()
        .optional()
        .describe("Absolute path to the project root (folder with package.json). Defaults to INSTALLED_VERSION_PROJECT or the server's cwd."),
      checkLatest: z
        .boolean()
        .optional()
        .describe("Also fetch npm's latest version to show drift (one network call). Default true."),
    },
  },
  async ({ package: pkg, projectDir, checkLatest }) => {
    const dir = projectDir || PROJECT_DIR;
    const manifest = await readManifest(dir);
    if (!manifest) {
      return fail(`No package.json found at ${dir}. Pass projectDir with the project root, or set INSTALLED_VERSION_PROJECT.`);
    }
    const lock = await readLockfile(dir);
    const r = await resolveInstalled(dir, pkg, manifest, lock);
    if (!r.installed) {
      const declared = r.declared ? ` It is declared as "${r.declared}" in package.json but ` : " It is ";
      return text(
        `'${pkg}' is NOT installed in ${dir}.${declared}not present in node_modules or the lockfile. ` +
          `Do not assume an API — install it first, or check the declared range.`
      );
    }
    const latest = checkLatest === false ? null : await fetchLatest(pkg);
    const drift = driftNote(r.installed, latest);
    return text(
      `# ${pkg}\n` +
        `installed:  ${r.installed}   (source: ${r.source})\n` +
        `declared:   ${r.declared || "(not in package.json — transitive dependency)"}\n` +
        (latest ? `latest:     ${latest}   — ${drift}\n` : ``) +
        `\nGround your code on ${pkg}@${r.installed}. Its API may differ from newer or older versions you were trained on.`
    );
  }
);

server.registerTool(
  "resolve_imports",
  {
    title: "Ground a set of imports on their installed versions",
    description:
      "Given the packages you are ABOUT TO import in a file, return the exact installed version of each in this project. " +
      "Use this at the start of writing/editing a file so every library call is grounded on the version really present. " +
      "Pass bare import specifiers (e.g. 'react-router-dom', '@aws-sdk/client-s3'); subpaths are normalized to the package.",
    inputSchema: {
      imports: z.array(z.string()).describe("Package/import specifiers you intend to use, e.g. ['react','zod','@tanstack/react-query/build']."),
      projectDir: z.string().optional().describe("Project root; defaults to INSTALLED_VERSION_PROJECT or cwd."),
    },
  },
  async ({ imports, projectDir }) => {
    const dir = projectDir || PROJECT_DIR;
    const manifest = await readManifest(dir);
    if (!manifest) return fail(`No package.json found at ${dir}.`);
    const lock = await readLockfile(dir);

    const pkgName = (spec: string): string => {
      if (spec.startsWith("@")) return spec.split("/").slice(0, 2).join("/");
      return spec.split("/")[0];
    };
    const unique = [...new Set(imports.map(pkgName))];
    const results: Resolved[] = [];
    for (const name of unique) results.push(await resolveInstalled(dir, name, manifest, lock));

    const rows = results.map((r) =>
      r.installed
        ? `${r.name.padEnd(32)} ${r.installed.padEnd(12)} (${r.source})`
        : `${r.name.padEnd(32)} NOT INSTALLED — do not assume its API`
    );
    return text(`# Installed versions in ${dir}\n\n${rows.join("\n")}`);
  }
);

server.registerTool(
  "project_versions",
  {
    title: "All installed dependency versions",
    description:
      "List every dependency's installed version in this project (from the lockfile), optionally filtered by a substring. " +
      "Use to audit what's actually present, or to answer 'what version of X is in here' across the whole tree including " +
      "transitive deps.",
    inputSchema: {
      projectDir: z.string().optional().describe("Project root; defaults to INSTALLED_VERSION_PROJECT or cwd."),
      filter: z.string().optional().describe("Only include package names containing this substring."),
      directOnly: z.boolean().optional().describe("Only direct dependencies from package.json (default false = whole tree)."),
      limit: z.number().optional().describe("Max rows (default 200)."),
    },
  },
  async ({ projectDir, filter, directOnly, limit }) => {
    const dir = projectDir || PROJECT_DIR;
    const manifest = await readManifest(dir);
    if (!manifest) return fail(`No package.json found at ${dir}.`);
    const lock = await readLockfile(dir);
    if (lock.kind === "none") {
      return fail(`No package-lock.json at ${dir}. project_versions needs an npm lockfile; use installed_version for single lookups via node_modules.`);
    }
    const direct = new Set([
      ...Object.keys(manifest.dependencies || {}),
      ...Object.keys(manifest.devDependencies || {}),
      ...Object.keys(manifest.optionalDependencies || {}),
    ]);
    let entries = [...lock.versions.entries()];
    if (directOnly) entries = entries.filter(([n]) => direct.has(n));
    if (filter) entries = entries.filter(([n]) => n.includes(filter));
    entries.sort((a, b) => a[0].localeCompare(b[0]));
    const cap = limit ?? 200;
    const shown = entries.slice(0, cap);
    const more = entries.length > cap ? `\n… ${entries.length - cap} more (raise limit or use filter)` : "";
    const rows = shown.map(([n, v]) => `${n.padEnd(40)} ${v}${direct.has(n) ? "  (direct)" : ""}`);
    return text(`# ${entries.length} installed package(s) in ${dir}${filter ? ` matching "${filter}"` : ""}\n\n${rows.join("\n")}${more}`);
  }
);

async function main() {
  await server.connect(new StdioServerTransport());
  console.error(`installed-version-mcp running (stdio). project: ${PROJECT_DIR}`);
}
main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
