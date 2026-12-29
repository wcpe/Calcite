import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { download, httpJson } from './net.js';
import type { CalcitePaths } from './paths.js';

export const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

const manifestVersion = z
  .object({
    id: z.string().regex(/\S/),
    /** "release", "snapshot", "old_beta" or "old_alpha". */
    type: z.string().regex(/\S/),
    url: z.string().url(),
    sha1: z.string().regex(/^[0-9a-f]{40}$/i),
    releaseTime: z.string().regex(/\S/),
  })
  .passthrough();

const manifestSchema = z
  .object({
    latest: z.object({ release: z.string(), snapshot: z.string() }),
    versions: z.array(manifestVersion).min(1),
  })
  .passthrough();

export type ManifestVersion = z.infer<typeof manifestVersion>;
export type Manifest = z.infer<typeof manifestSchema>;

interface Download {
  url: string;
  sha1: string;
  size: number;
}

export interface VersionJson {
  id: string;
  type: string;
  releaseTime: string;
  javaVersion?: { majorVersion: number; component?: string };
  downloads: { client: Download; client_mappings?: Download; server?: Download };
  assetIndex?: { id: string };
  arguments?: { game?: unknown[]; jvm?: unknown[] };
  minecraftArguments?: string;
}

const MANIFEST_TTL_MS = 180 * 24 * 60 * 60_000;
// The filesystem clock can be slightly ahead of Date.now() immediately after a write.
const MANIFEST_CLOCK_SKEW_MS = 1_000;

function checkedManifest(input: unknown): Manifest {
  const result = manifestSchema.safeParse(input);
  if (!result.success) throw new Error('Invalid Mojang version manifest');
  const { latest, versions } = result.data;
  if (!versions.some((v) => v.id === latest.release) || !versions.some((v) => v.id === latest.snapshot)) {
    throw new Error('Invalid Mojang version manifest: missing latest versions');
  }
  return result.data;
}

interface ManifestOptions {
  refresh?: boolean;
  pinnedId?: string;
  /** A connectivity check must report an unavailable host even if the cache works. */
  allowFallback?: boolean;
  onRefresh?: (status: 'updated' | 'cached') => void;
}

export async function getManifest(
  paths: CalcitePaths,
  { refresh = false, pinnedId, allowFallback = true, onRefresh }: ManifestOptions = {},
): Promise<Manifest> {
  const file = join(paths.meta, 'version_manifest_v2.json');
  let cached: Manifest | undefined;
  try {
    const info = await stat(file);
    cached = checkedManifest(JSON.parse(await readFile(file, 'utf8')));
    const age = Date.now() - info.mtimeMs;
    const fresh = age >= -MANIFEST_CLOCK_SKEW_MS && age < MANIFEST_TTL_MS;
    // A newly requested exact id can be newer than the cache. Give it one lookup immediately.
    if (!refresh && fresh && (!pinnedId || cached.versions.some((v) => v.id === pinnedId))) return cached;
  } catch {
    // The file is absent, unreadable or incompatible.
  }

  const tmp = `${file}.${randomUUID()}.tmp`;
  let next: Manifest;
  try {
    const opts = cached || refresh ? { retries: 0, timeoutMs: 15_000, idleMs: 15_000 } : undefined;
    next = checkedManifest(await httpJson<unknown>(MANIFEST_URL, opts));
    if (pinnedId && cached?.versions.some((v) => v.id === pinnedId) && !next.versions.some((v) => v.id === pinnedId)) {
      throw new Error(`Mojang manifest no longer contains the requested version "${pinnedId}"`);
    }
    await mkdir(paths.meta, { recursive: true });
    await writeFile(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    if (!cached || !allowFallback) throw err;
    onRefresh?.('cached');
    return cached;
  }
  onRefresh?.('updated');
  return next;
}

/** Resolves "latest"/"release", "snapshot"/"latest-snapshot" or an exact id. */
export async function resolveVersion(paths: CalcitePaths, spec: string): Promise<ManifestVersion> {
  const release = spec === 'latest' || spec === 'release' || spec === 'latest-release';
  const snapshot = spec === 'snapshot' || spec === 'latest-snapshot';
  const manifest = await getManifest(paths, { pinnedId: release || snapshot ? undefined : spec });
  const id = release ? manifest.latest.release : snapshot ? manifest.latest.snapshot : spec;
  const found = manifest.versions.find((v) => v.id === id);
  if (!found) throw new Error(`Unknown Minecraft version "${spec}"`);
  return found;
}

/** Version JSON, stored where HeadlessMC expects it (minecraft/versions/<id>/<id>.json). */
export async function getVersionJson(paths: CalcitePaths, version: ManifestVersion): Promise<VersionJson> {
  const file = join(paths.minecraft, 'versions', version.id, `${version.id}.json`);
  await download(version.url, file, { sha1: version.sha1 });
  return JSON.parse(await readFile(file, 'utf8')) as VersionJson;
}

/** Downloads the client jar where HeadlessMC expects it. */
export async function ensureClientJar(paths: CalcitePaths, json: VersionJson): Promise<string> {
  const file = join(paths.minecraft, 'versions', json.id, `${json.id}.jar`);
  await download(json.downloads.client.url, file, { sha1: json.downloads.client.sha1 });
  return file;
}

/** Java major version required by the game (versions before 1.17 default to 8). */
export function requiredJavaMajor(json: VersionJson): number {
  return json.javaVersion?.majorVersion ?? 8;
}

/** Whether the game understands --quickPlayMultiplayer (1.20+); older versions use --server/--port. */
export function supportsQuickPlay(json: VersionJson): boolean {
  return JSON.stringify(json.arguments?.game ?? []).includes('quickPlayMultiplayer');
}
