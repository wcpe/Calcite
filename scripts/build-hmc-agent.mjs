// Builds vendor/calcite-hmc-agent.jar (Java 8 bytecode) from hmc-agent/src/main/java.
// The agent runs inside the HeadlessMC launcher JVM to lift the offline-account headless
// enforcement when the user explicitly opts into offline rendering.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JAVAC_OPTIONS, jdkTool, listJava } from './build-probe.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'hmc-agent', 'src', 'main', 'java');
const out = join(root, 'hmc-agent', 'build', 'classes');
const jarFile = join(root, 'vendor', 'calcite-hmc-agent.jar');

function main() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  mkdirSync(dirname(jarFile), { recursive: true });
  execFileSync(jdkTool('javac'), [...JAVAC_OPTIONS, '-d', out, ...listJava(src)], {
    stdio: 'inherit',
  });
  const manifest = join(root, 'hmc-agent', 'build', 'MANIFEST.MF');
  writeFileSync(
    manifest,
    [
      'Manifest-Version: 1.0',
      'Premain-Class: calcite.hmcagent.HmcOfflineRenderAgent',
      'Agent-Class: calcite.hmcagent.HmcOfflineRenderAgent',
      'Can-Retransform-Classes: false',
      'Implementation-Title: calcite-hmc-agent',
      '',
    ].join('\n'),
  );
  rmSync(jarFile, { force: true });
  execFileSync(jdkTool('jar'), ['cfm', jarFile, manifest, '-C', out, '.'], { stdio: 'inherit' });
  console.log(`built ${jarFile}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
