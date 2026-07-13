// Resolve the versions ACTUALLY installed in a project, from the most
// authoritative local sources: node_modules/<pkg>/package.json first, then
// the lockfile. All local, no network.
import { readFile } from "node:fs/promises";
import path from "node:path";

export interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

export const PROJECT_DIR = process.env.INSTALLED_VERSION_PROJECT || process.cwd();

async function readJson(file: string): Promise<any | null> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

export async function readManifest(dir: string): Promise<Manifest | null> {
  return readJson(path.join(dir, "package.json"));
}

// The declared range for a dependency across all dependency sections.
export function declaredRange(m: Manifest | null, name: string): string | null {
  if (!m) return null;
  return (
    m.dependencies?.[name] ||
    m.devDependencies?.[name] ||
    m.optionalDependencies?.[name] ||
    m.peerDependencies?.[name] ||
    null
  );
}

// Authoritative: the version field in node_modules/<pkg>/package.json.
export async function installedFromNodeModules(dir: string, name: string): Promise<string | null> {
  const pj = await readJson(path.join(dir, "node_modules", ...name.split("/"), "package.json"));
  return pj?.version || null;
}

interface LockEntry {
  version: string;
}
export interface Lockfile {
  kind: "npm" | "none";
  // map of package name -> resolved version (best-effort, top-level + nested)
  versions: Map<string, string>;
}

// Parse package-lock.json (v2/v3 `packages` map, and v1 `dependencies`).
export async function readLockfile(dir: string): Promise<Lockfile> {
  const lock = await readJson(path.join(dir, "package-lock.json"));
  const versions = new Map<string, string>();
  if (!lock) return { kind: "none", versions };

  // v2/v3: packages keyed by path like "node_modules/foo" or "node_modules/a/node_modules/b"
  if (lock.packages && typeof lock.packages === "object") {
    for (const [pkgPath, meta] of Object.entries(lock.packages as Record<string, LockEntry>)) {
      if (!pkgPath) continue; // "" is the root
      const idx = pkgPath.lastIndexOf("node_modules/");
      if (idx < 0) continue;
      const name = pkgPath.slice(idx + "node_modules/".length);
      if (meta?.version && !versions.has(name)) versions.set(name, meta.version);
    }
  }
  // v1 fallback: nested dependencies tree
  const walk = (deps: Record<string, any> | undefined) => {
    if (!deps) return;
    for (const [name, meta] of Object.entries(deps)) {
      if (meta?.version && !versions.has(name)) versions.set(name, meta.version);
      walk(meta?.dependencies);
    }
  };
  walk(lock.dependencies);
  return { kind: "npm", versions };
}

export interface Resolved {
  name: string;
  declared: string | null;
  installed: string | null;
  source: "node_modules" | "lockfile" | "not-installed";
}

export async function resolveInstalled(
  dir: string,
  name: string,
  manifest: Manifest | null,
  lock: Lockfile
): Promise<Resolved> {
  const declared = declaredRange(manifest, name);
  const fromNM = await installedFromNodeModules(dir, name);
  if (fromNM) return { name, declared, installed: fromNM, source: "node_modules" };
  const fromLock = lock.versions.get(name);
  if (fromLock) return { name, declared, installed: fromLock, source: "lockfile" };
  return { name, declared, installed: null, source: "not-installed" };
}
