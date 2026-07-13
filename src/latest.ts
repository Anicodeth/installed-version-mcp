// Optional network call: fetch the latest published version to show drift.
// Kept separate so the core (installed-version resolution) is fully offline.
const NPM_REGISTRY = process.env.NPM_REGISTRY || "https://registry.npmjs.org";

function encode(pkg: string): string {
  return pkg.startsWith("@") ? "@" + encodeURIComponent(pkg.slice(1)) : encodeURIComponent(pkg);
}

export async function fetchLatest(name: string): Promise<string | null> {
  try {
    const res = await fetch(`${NPM_REGISTRY}/${encode(name)}/latest`, {
      headers: { "user-agent": "installed-version-mcp", accept: "application/json" },
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    return data?.version || null;
  } catch {
    return null;
  }
}
