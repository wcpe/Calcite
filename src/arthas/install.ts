import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { withLock } from '../lock.js';
import { logger } from '../log.js';
import { download, hashFile } from '../net.js';
import type { CalcitePaths } from '../paths.js';

const execFileAsync = promisify(execFile);
const log = logger('arthas');

/**
 * Pinned Arthas release. The runtime is downloaded on demand (never bundled into the npm package) because the full
 * closure is ~17 MB; the probe jar stays around 1 MB.
 */
export const ARTHAS_VERSION = '4.3.5';

/** Official Maven Central artifact holding the complete standalone runtime. */
export const ARTHAS_ARCHIVE_URL = `https://repo1.maven.org/maven2/com/taobao/arthas/arthas-packaging/${ARTHAS_VERSION}/arthas-packaging-${ARTHAS_VERSION}-bin.zip`;

/** SHA-256 published next to the artifact by the Arthas project. */
export const ARTHAS_ARCHIVE_SHA256 = '2f75ea954ead5d02c4a743ecd783fd92f546a44ef3aee437ea5066eb30ad07bf';

/**
 * Files the in-process bootstrap needs, relative to the extracted runtime root.
 *
 * <p>{@code arthas-spy.jar} must sit next to {@code arthas-core.jar}: {@code ArthasBootstrap.initSpy()} opens it by
 * that exact path and fails with a {@link java.nio.file.NoSuchFileException} otherwise. {@code logback.xml} is read
 * from the same directory; without it Arthas logs a warning and loses its log configuration.</p>
 */
export const ARTHAS_REQUIRED_FILES = ['arthas-core.jar', 'arthas-spy.jar', 'logback.xml'] as const;

/** Marks a runtime directory as fully extracted and verified. */
const VERIFIED_MARKER = '.verified';

/** Directory holding the runtime of a pinned version. */
export function arthasRuntimeDir(paths: CalcitePaths, version = ARTHAS_VERSION): string {
  return join(paths.home, 'arthas', version);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Locates the directory that actually holds {@code arthas-core.jar} inside an extracted archive. */
async function findRuntimeRoot(dir: string): Promise<string | null> {
  if (await exists(join(dir, 'arthas-core.jar'))) return dir;
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const nested = join(dir, entry);
    if ((await stat(nested).catch(() => null))?.isDirectory() && (await exists(join(nested, 'arthas-core.jar')))) {
      return nested;
    }
  }
  return null;
}

/** True when every required file is present and the marker records a matching archive hash. */
async function isVerified(dir: string): Promise<boolean> {
  for (const file of ARTHAS_REQUIRED_FILES) {
    if (!(await exists(join(dir, file)))) return false;
  }
  try {
    const marker = await readFile(join(dir, VERIFIED_MARKER), 'utf8');
    return marker.trim() === ARTHAS_ARCHIVE_SHA256;
  } catch {
    return false;
  }
}

/**
 * Picks a tar fallback that understands the current platform's paths.
 *
 * <p>ZIP extraction prefers the native `unzip` utility. The tar fallback remains useful on systems without unzip,
 * but it is deliberately no longer the primary Linux path because GNU tar does not reliably treat ZIP archives as
 * archives.</p>
 */
async function tarExecutable(): Promise<string> {
  if (process.platform === 'win32') {
    const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (await exists(system)) return system;
  }
  return 'tar';
}

function isMissingExecutable(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

async function extractArchive(archive: string, staging: string): Promise<void> {
  try {
    await execFileAsync('unzip', ['-q', '-o', archive, '-d', staging], { timeout: 10 * 60_000 });
    return;
  } catch (error) {
    if (!isMissingExecutable(error)) {
      throw new Error(`Failed to extract Arthas ZIP with unzip: ${(error as Error).message}`, { cause: error });
    }
  }

  try {
    await execFileAsync(await tarExecutable(), ['-xf', archive, '-C', staging], { timeout: 10 * 60_000 });
  } catch (error) {
    throw new Error(`Failed to extract Arthas ZIP: unzip is unavailable and tar failed: ${(error as Error).message}`, { cause: error });
  }
}

export interface ArthasRuntime {
  /** Directory holding arthas-core.jar, arthas-spy.jar and logback.xml. */
  dir: string;
  version: string;
}

/**
 * Returns the Arthas runtime, downloading and extracting the official archive on first use.
 *
 * <p>The archive is verified against {@link ARTHAS_ARCHIVE_SHA256} while downloading, extracted into a staging
 * directory and only then moved into place, so an interrupted run never leaves a half-populated runtime behind.</p>
 */
export async function ensureArthas(paths: CalcitePaths, opts: { allowDownload?: boolean } = {}): Promise<ArthasRuntime> {
  const dir = arthasRuntimeDir(paths);
  if (await isVerified(dir)) return { dir, version: ARTHAS_VERSION };
  if (opts.allowDownload === false) {
    throw new Error(
      `The Arthas runtime ${ARTHAS_VERSION} is not installed (${dir}) and automatic download is disabled; run "calcite arthas install" or enable downloads`,
    );
  }
  return withLock(`${dir}.lock`, async () => {
    if (await isVerified(dir)) return { dir, version: ARTHAS_VERSION };
    const archive = join(paths.home, 'arthas', `arthas-packaging-${ARTHAS_VERSION}-bin.zip`);
    log.info(`downloading Arthas ${ARTHAS_VERSION}`);
    await download(ARTHAS_ARCHIVE_URL, archive, { sha256: ARTHAS_ARCHIVE_SHA256 });
    const staging = `${dir}.extract`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    await extractArchive(archive, staging);
    const root = await findRuntimeRoot(staging);
    if (!root) throw new Error(`Extracted Arthas ${ARTHAS_VERSION} but found no arthas-core.jar in ${staging}`);
    for (const file of ARTHAS_REQUIRED_FILES) {
      if (!(await exists(join(root, file)))) throw new Error(`Arthas runtime is missing ${file} (looked in ${root})`);
    }
    await writeFile(join(root, VERIFIED_MARKER), ARTHAS_ARCHIVE_SHA256);
    await rm(dir, { recursive: true, force: true });
    await mkdir(join(dir, '..'), { recursive: true });
    await rename(root, dir);
    await rm(staging, { recursive: true, force: true });
    await rm(archive, { force: true });
    log.info(`Arthas ${ARTHAS_VERSION} ready in ${dir}`);
    return { dir, version: ARTHAS_VERSION };
  });
}

/** Installs the runtime without launching a client (backs `calcite arthas install`). */
export async function installArthas(paths: CalcitePaths): Promise<{ version: string; dir: string }> {
  const runtime = await ensureArthas(paths);
  return { version: runtime.version, dir: runtime.dir };
}

/** SHA-256 of the cached core jar, for diagnostics. */
export async function arthasCoreHash(dir: string): Promise<string> {
  return hashFile(join(dir, 'arthas-core.jar'), 'sha256');
}
