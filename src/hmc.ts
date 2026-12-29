import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { ensureLauncherJava } from './java.js';
import { download, hashFile, javaProxyProps } from './net.js';
import type { CalcitePaths } from './paths.js';

/** Pinned HeadlessMC release (MIT, https://github.com/headlesshq/headlessmc). */
export const HMC_VERSION = '3.0.0-RC3';
export const HMC_URL = `https://github.com/headlesshq/headlessmc/releases/download/${HMC_VERSION}/headlessmc.jar`;
export const HMC_SHA256 = 'dcc061a336ecf7aa638794bd47840fa9970b31d562e630e84c3d587c906153a8';

/** A per-home local build is opt-in. Never replace the pinned upstream jar with a fork. */
async function localHmc(paths: CalcitePaths): Promise<string | undefined> {
  const pin = join(paths.hmcJars, 'local.sha256');
  let digest: string;
  try {
    digest = (await readFile(pin, 'utf8')).trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(`Invalid HeadlessMC SHA-256 in ${pin}`);
  const file = join(paths.hmcJars, `headlessmc-${digest}.jar`);
  if ((await hashFile(file, 'sha256')) !== digest) throw new Error(`Local HeadlessMC SHA-256 mismatch: ${file}`);
  return file;
}

/** Explicit environment settings take precedence over the local pin and the upstream default. */
async function configuredLocalHmc(paths: CalcitePaths): Promise<string | undefined> {
  if (process.env.CALCITE_HMC_JAR) return process.env.CALCITE_HMC_JAR;
  if (!process.env.CALCITE_HMC_URL) return localHmc(paths);
}

export async function ensureHmc(paths: CalcitePaths): Promise<string> {
  const local = await configuredLocalHmc(paths);
  if (local) return local;
  const file = join(paths.hmcJars, `headlessmc-${HMC_VERSION}.jar`);
  await download(process.env.CALCITE_HMC_URL || HMC_URL, file, { sha256: HMC_SHA256 });
  return file;
}

/** Reuse public metadata across installations and launches. Keep account data and version matches per instance. */
export function hmcMinecraftProperties(minecraftDir: string): Record<string, string> {
  return {
    'hmc.files.mc': minecraftDir,
    'hmc.version-index.directory': join(minecraftDir, '.calcite', 'version-index'),
    // Calcite manages both runtimes. A private launcher home would check for updates on every new instance.
    'hmc.updater.enabled': 'false',
    'hmc.java.check-for-updates': 'false',
  };
}

export const HMC_INDEXES = ['vanilla', 'fabric', 'forge', 'neoforge'] as const;

/** Only the local HeadlessMC fork has the version refresh command. Never fetch a launcher to list versions. */
export async function refreshHmcIndexes(paths: CalcitePaths, target: string, report: (line: string) => void): Promise<void> {
  const hmcJar = await configuredLocalHmc(paths);
  if (!hmcJar) {
    if (target !== 'all') throw new Error('Refreshing platform indexes requires the local HeadlessMC build');
    report('No local HeadlessMC build configured, refreshing the Mojang manifest only');
    return;
  }
  const java = await ensureLauncherJava(paths, { allowDownload: false });
  await mkdir(paths.hmcHome, { recursive: true });
  const location = await mkdtemp(join(paths.hmcHome, 'refresh-'));
  try {
    const pending = new Set<string>(target === 'all' ? HMC_INDEXES : [target]);
    const run = runHmc({
      javaPath: java.path,
      hmcJar,
      location,
      props: hmcMinecraftProperties(paths.minecraft),
      command: ['version', 'refresh', ...(target === 'all' ? [] : [target])],
      onLine: (line) => {
        const status = /Version index ([a-z]+): .+/.exec(line);
        if (status && pending.delete(status[1])) report(status[0]);
      },
    });
    // The last status can still be buffered when the child emits exit. Wait for the pipes to close too.
    const code = await new Promise<number | null>((resolve) => run.child.once('close', resolve));
    if (code !== 0 || pending.size) {
      throw new Error('HeadlessMC could not refresh indexes. Check that the local build supports "version refresh".');
    }
  } finally {
    await rm(location, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Escapes one entry of a comma separated HeadlessMC list setting. */
export function hmcListEntry(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/,/g, '\\,');
}

/** Converts a Java executable path to the Java home path expected by HeadlessMC. */
export function hmcJavaHome(javaPath: string): string {
  return javaPath.replace(/[\\/]bin[\\/]java(?:\.exe)?$/i, '');
}

/** Quotes one argument for HeadlessMC's `--jvm`/`--game` options, which are split like a shell command line. */
export function hmcQuote(arg: string): string {
  return `"${arg.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/**
 * Writes the HeadlessMC profile used when launching `versionId` from `location`. HeadlessMC only runs a version
 * with the exact Java major the version asks for; the profile pins the runtime Calcite chose instead. With a
 * {@code loader} the profile selects that platform (fabric, forge, neoforge) and build for Minecraft {@code versionId}.
 */
export async function writeHmcProfile(
  location: string,
  versionId: string,
  gameDir: string,
  javaMajor: number,
  loader?: { kind: string; build?: string },
): Promise<void> {
  const build = loader ? hmcVersionArgs(versionId, loader).at(2) : undefined;
  const version = { side: null, platform: loader?.kind ?? 'vanilla', version: versionId, build: build ?? null };
  const profile = {
    name: 'calcite',
    version,
    currentVersion: version,
    path: pathToFileURL(gameDir).href,
    options: { resolution: null, quickPlayPath: null, join: null, demo: false },
    patchers: [],
    systemProperties: {},
    vmArgs: [],
    gameArgs: [],
    javaVersion: javaMajor,
    eulaStatus: 'UNKNOWN',
    hasDefaultClientJvmArgs: true,
    hmcVersion: 0,
  };
  await mkdir(join(location, 'profiles'), { recursive: true });
  await writeFile(join(location, 'profiles', 'calcite.json'), JSON.stringify(profile, null, 2));
}

/**
 * HeadlessMC's version argument: "1.21.11", or "fabric 1.21.11 0.19.5" for a mod loader. HeadlessMC names NeoForge
 * builds without the Minecraft part of their version (NeoForge 21.11.45 for 1.21.11 is build "45").
 */
export function hmcVersionArgs(versionId: string, loader?: { kind: string; build?: string }): string[] {
  if (!loader) return [versionId];
  let build = loader.build;
  if (build && loader.kind === 'neoforge') {
    const prefix = `${versionId.startsWith('1.') ? versionId.slice(2) : versionId}.`;
    if (build.startsWith(prefix)) build = build.slice(prefix.length);
  }
  return [loader.kind, versionId, ...(build ? [build] : [])];
}

export interface HmcRun {
  child: ChildProcess;
  /** Resolves with the exit code when the HeadlessMC process exits. */
  exited: Promise<number | null>;
}

export interface HmcRunOptions {
  javaPath: string;
  /** JVM options for the launcher only, never forwarded to the game. */
  launcherArgs?: string[];
  hmcJar: string;
  /** HeadlessMC files location (config, accounts, caches) of this run. */
  location: string;
  /** hmc.* (and other) system properties for this run. */
  props?: Record<string, string>;
  /** HeadlessMC command line, e.g. ["launch", "1.21.11", "--headless"]. */
  command: string[];
  /** Optional wrapper command prepended before java (e.g. ["/opt/VirtualGL/bin/vglrun", "-d", "/dev/dri/renderD128"]). */
  commandPrefix?: string[];
  env?: NodeJS.ProcessEnv;
  onLine?: (line: string) => void;
}

const live = new Set<ChildProcess>();
let exitGuard = false;

/** Kills every still-running HeadlessMC tree when the host process exits, so nothing is orphaned. */
function guardExit(): void {
  if (exitGuard) return;
  exitGuard = true;
  const killAll = () => {
    for (const child of live) {
      if (child.pid === undefined || child.exitCode !== null) continue;
      if (process.platform === 'win32')
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else signalGroup(child, child.pid, 'SIGKILL');
    }
    live.clear();
  };
  process.once('exit', killAll);
  // A signal without a handler terminates Node without an 'exit' event; when nobody else handles it, clean up and
  // die with the conventional status. Hosts that handle the signal themselves end up in 'exit' above.
  for (const [signal, code] of [
    ['SIGTERM', 143],
    ['SIGHUP', 129],
    ['SIGINT', 130],
  ] as const) {
    process.on(signal, () => {
      if (process.listenerCount(signal) > 1) return;
      killAll();
      process.exit(code);
    });
  }
}

/**
 * Makes a JVM write its console output as UTF-8 whatever the system locale says. Chat and logs are read from that
 * output; before Java 18 the default follows the locale, which turns non-ASCII text into "?" under POSIX/C.
 */
export const UTF8_CONSOLE_PROPS: Readonly<Record<string, string>> = {
  'file.encoding': 'UTF-8',
  'stdout.encoding': 'UTF-8', // Java 19+
  'stderr.encoding': 'UTF-8',
  'sun.stdout.encoding': 'UTF-8', // older JDKs
  'sun.stderr.encoding': 'UTF-8',
};

/**
 * Runs one HeadlessMC command non-interactively; HeadlessMC exits once the command (and a launched game) finished.
 * Settings are passed as -D system properties, which take precedence over any config file.
 */
export function runHmc(opts: HmcRunOptions): HmcRun {
  const props: Record<string, string> = {
    'hmc.files.location': opts.location,
    'hmc.jline.enabled': 'false',
    'hmc.log.console-level': 'INFO',
    // Keep the HeadlessMC launcher JVM headless on macOS so it never spawns a Dock icon or steals focus.
    ...(process.platform === 'darwin' ? { 'java.awt.headless': 'true' } : {}),
    ...UTF8_CONSOLE_PROPS,
    ...javaProxyProps(),
    ...opts.props,
  };
  const javaArgs = [
    ...(opts.launcherArgs ?? []),
    ...Object.entries(props).map(([k, v]) => `-D${k}=${v}`),
    '-jar',
    opts.hmcJar,
    ...opts.command,
  ];
  const [execBin, execArgs] = opts.commandPrefix?.length
    ? [opts.commandPrefix[0], [...opts.commandPrefix.slice(1), opts.javaPath, ...javaArgs]]
    : [opts.javaPath, javaArgs];
  mkdirSync(opts.location, { recursive: true });
  const child = spawn(execBin, execArgs, {
    cwd: opts.location,
    env: opts.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    // own process group on POSIX so the whole tree (launcher + game) can be stopped together
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  guardExit();
  live.add(child);
  child.once('exit', () => live.delete(child));
  for (const stream of [child.stdout, child.stderr]) {
    const rl = createInterface({ input: stream });
    // 同上：子进程拆除期流重置经 readline 转投 Interface，吸收不遮蔽 line 消费
    rl.on('error', () => undefined);
    rl.on('line', (line) => opts.onLine?.(line));
  }
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
    child.once('error', () => resolve(null));
  });
  return { child, exited };
}

/** Signals the process group led by {@code child} (see {@link runHmc}), or the child alone when that fails. */
function signalGroup(child: ChildProcess, pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    child.kill(signal);
  }
}

/** Stops a process tree started by {@link runHmc}. */
export async function killTree(child: ChildProcess, graceMs = 5000): Promise<void> {
  const pid = child.pid;
  if (child.exitCode !== null || child.signalCode !== null || pid === undefined) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    signalGroup(child, pid, 'SIGTERM');
    const timer = setTimeout(() => signalGroup(child, pid, 'SIGKILL'), graceMs);
    void exited.finally(() => clearTimeout(timer));
  }
  await Promise.race([exited, new Promise((r) => setTimeout(r, graceMs * 2))]);
}
