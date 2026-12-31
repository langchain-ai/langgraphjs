import type { Config } from "./config.mjs";

const PYPI_URL = "https://pypi.org/pypi/langgraph-api/json";
const RANGE_PATTERN = /^(>~=|~=)\s*(.+)$/;
const VERSION_PATTERN = /^(\d+(?:\.\d+){0,2})(?:\.?(dev|rc)(\d+))?$/;

function parseVersion(version: string) {
  const match = VERSION_PATTERN.exec(version);
  if (!match || match[0] !== version) return undefined;
  const [, release, stage, serial] = match;
  const parts = release.split(".").map(Number);
  if (
    !parts.every(
      (part) => Number.isSafeInteger(part) && part < Number.MAX_SAFE_INTEGER
    ) ||
    !Number.isSafeInteger(Number(serial ?? 0))
  )
    return undefined;
  return {
    release: parts,
    stage: stage === "dev" ? 0 : stage === "rc" ? 1 : 2,
    serial: Number(serial ?? 0),
  };
}

type Version = NonNullable<ReturnType<typeof parseVersion>>;

function compareParts(a: number[], b: number[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function compareVersions(a: Version, b: Version) {
  return (
    compareParts(a.release, b.release) ||
    a.stage - b.stage ||
    a.serial - b.serial
  );
}

function parseRange(value: string) {
  const match = RANGE_PATTERN.exec(value);
  const floor = match && parseVersion(match[2].trim());
  if (!floor) return undefined;
  return { floor, floating: match[1] === ">~=" };
}

export function isApiVersionRange(value: string) {
  return parseRange(value) !== undefined;
}

async function fetchReleases() {
  const response = await fetch(PYPI_URL, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { releases } = (await response.json()) as { releases?: unknown };
  if (
    typeof releases !== "object" ||
    releases === null ||
    Array.isArray(releases)
  ) {
    throw new Error("invalid releases response");
  }
  return Object.entries(releases);
}

export async function resolveApiVersion(value: string | undefined) {
  if (!value?.includes("~")) return value;
  const range = parseRange(value);
  if (!range) {
    throw new Error(
      `Invalid api_version range ${JSON.stringify(value)}. Use ~= or >~= followed by a version, e.g. ~=0.18.0.`
    );
  }

  let releases: Awaited<ReturnType<typeof fetchReleases>>;
  try {
    releases = await fetchReleases();
  } catch (error) {
    throw new Error(
      `Could not resolve api_version ${JSON.stringify(value)} from PyPI. Pin an exact version to build offline.`,
      { cause: error }
    );
  }

  const { floor, floating } = range;
  const [major, minor] = floor.release;
  const upper = floor.release.length === 3 ? [major, minor + 1] : [major + 1];
  let best: { tag: string; version: Version } | undefined;
  for (const [tag, files] of releases) {
    const version = parseVersion(tag);
    if (
      !version ||
      !Array.isArray(files) ||
      !files.some(
        (file: unknown) =>
          typeof file === "object" &&
          file !== null &&
          !("yanked" in file && file.yanked)
      )
    )
      continue;

    const floorOrder = compareVersions(version, floor);
    if (
      floorOrder < 0 ||
      (floor.stage === 0 && version.stage === 0 && floorOrder !== 0)
    )
      continue;
    const outside =
      compareParts(version.release.slice(0, upper.length), upper) >= 0;
    if (outside && (!floating || version.stage !== 2)) continue;
    if (!best || compareVersions(version, best.version) > 0)
      best = { tag, version };
  }
  if (!best) {
    throw new Error(
      `No published langgraph-api releases match api_version ${JSON.stringify(value)}. Pin an exact version or choose a different range.`
    );
  }
  return best.tag;
}

export async function resolveConfigApiVersion(config: Config): Promise<Config> {
  const apiVersion = await resolveApiVersion(config.api_version);
  return apiVersion === config.api_version
    ? config
    : { ...config, api_version: apiVersion };
}
