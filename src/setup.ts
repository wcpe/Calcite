import { execFileSync } from 'node:child_process';
import { installSkills } from './skills.js';
import { VERSION } from './version.js';

export async function setup(options: { dryRun?: boolean; skillsOnly?: boolean }): Promise<void> {
  const packageSpec = '@wcpe/calcite@' + VERSION;
  if (options.dryRun) {
    if (!options.skillsOnly) console.log('would install -g ' + packageSpec);
    console.log('would install bundled skills into ~/.agents/skills');
    return;
  }
  if (!options.skillsOnly) {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npm, ['install', '-g', packageSpec, '--no-audit', '--no-fund'], { stdio: 'inherit', windowsHide: true });
  }
  for (const line of await installSkills({ global: true })) console.log(line);
}
