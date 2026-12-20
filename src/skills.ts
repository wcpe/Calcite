import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SkillInfo {
  name: string;
  description: string;
  version?: string;
  path: string;
}

export interface SkillStatus {
  name: string;
  bundled: boolean;
  global: boolean;
  project: boolean;
  globalPath: string;
  projectPath: string;
}

const bundledRoot = fileURLToPath(new URL('../skills/', import.meta.url));
const globalRoot = join(process.env.HOME ?? process.env.USERPROFILE ?? homedir(), '.agents', 'skills');
const markerName = '.calcite-managed.json';

function projectRoot(root = process.cwd()): string {
  return join(root, '.agents', 'skills');
}

function splitTarget(target: string): { name: string; path: string } {
  const normalized = target.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  const [name, ...rest] = normalized.split('/');
  if (!name || name === '.' || name === '..' || name.includes('..')) throw new Error('Invalid skill path: ' + target);
  return { name, path: rest.join('/') };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function frontmatter(path: string): Promise<{ description: string; version?: string }> {
  const text = await readFile(path, 'utf8');
  const metadata = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const description =
    /^description:\s*(.+)$/m
      .exec(metadata)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, '') ?? '';
  const version = /^version:\s*(.+)$/m
    .exec(metadata)?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, '');
  return { description, ...(version ? { version } : {}) };
}

export async function listSkills(): Promise<SkillInfo[]> {
  const entries = await readdir(bundledRoot, { withFileTypes: true });
  const skills: SkillInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillPath = join(bundledRoot, entry.name);
    if (!(await exists(join(skillPath, 'SKILL.md')))) continue;
    skills.push({ name: entry.name, path: skillPath, ...(await frontmatter(join(skillPath, 'SKILL.md'))) });
  }
  return skills.sort((left, right) => left.name.localeCompare(right.name));
}

export async function readSkill(target: string): Promise<{ name: string; path: string; content: string }> {
  const { name, path } = splitTarget(target);
  const skill = join(bundledRoot, name);
  if (!(await exists(join(skill, 'SKILL.md')))) throw new Error('Unknown skill: ' + name);
  const relativePath = path || 'SKILL.md';
  const clean = resolve(skill, relativePath);
  const skillRoot = resolve(skill) + (process.platform === 'win32' ? '\\' : '/');
  if (!clean.startsWith(skillRoot)) throw new Error('Skill path escapes the skill directory: ' + target);
  if (!(await exists(clean))) throw new Error('Skill file not found: ' + target);
  return { name, path: relative(skill, clean).replaceAll('\\', '/'), content: await readFile(clean, 'utf8') };
}

export async function listSkillPath(target: string): Promise<{ path: string; directory: boolean }[]> {
  const { name, path } = splitTarget(target);
  const skill = join(bundledRoot, name);
  if (!(await exists(join(skill, 'SKILL.md')))) throw new Error('Unknown skill: ' + name);
  const clean = resolve(skill, path || '.');
  const skillRoot = resolve(skill) + (process.platform === 'win32' ? '\\' : '/');
  if (clean !== resolve(skill) && !clean.startsWith(skillRoot)) throw new Error('Skill path escapes the skill directory: ' + target);
  const entries = await readdir(clean, { withFileTypes: true });
  return entries
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((entry) => ({
      path: relative(skill, join(clean, entry.name)).replaceAll('\\', '/'),
      directory: entry.isDirectory(),
    }));
}

async function managed(path: string): Promise<boolean> {
  if (!(await exists(join(path, markerName)))) return false;
  try {
    const value = JSON.parse(await readFile(join(path, markerName), 'utf8')) as { source?: string };
    return value.source === 'calcite';
  } catch {
    return false;
  }
}

export async function skillStatus(root = process.cwd()): Promise<SkillStatus[]> {
  const skills = await listSkills();
  const project = projectRoot(root);
  return Promise.all(
    skills.map(async (skill) => {
      const globalPath = join(globalRoot, skill.name);
      const projectPath = join(project, skill.name);
      return {
        name: skill.name,
        bundled: true,
        global: await managed(globalPath),
        project: await managed(projectPath),
        globalPath,
        projectPath,
      };
    }),
  );
}

async function installOne(skill: SkillInfo, destination: string, dryRun: boolean): Promise<string> {
  const target = join(destination, skill.name);
  if (await exists(target)) {
    if (!(await managed(target))) throw new Error('Skill already exists and is not managed by Calcite: ' + target);
    return 'kept ' + skill.name;
  }
  if (dryRun) return 'would install ' + skill.name + ' -> ' + target;
  await mkdir(destination, { recursive: true });
  await cp(skill.path, target, { recursive: true });
  await writeFile(join(target, markerName), JSON.stringify({ source: 'calcite', version: skill.version ?? 'bundled' }) + '\n');
  return 'installed ' + skill.name + ' -> ' + target;
}

export async function installSkills(
  options: { global?: boolean; project?: boolean; dryRun?: boolean; root?: string } = {},
): Promise<string[]> {
  const targetGlobal = options.global ?? !options.project;
  const targetProject = options.project ?? false;
  const skills = await listSkills();
  const output: string[] = [];
  for (const skill of skills) {
    if (targetGlobal) output.push(await installOne(skill, globalRoot, options.dryRun ?? false));
    if (targetProject) output.push(await installOne(skill, projectRoot(options.root), options.dryRun ?? false));
  }
  return output;
}

export async function uninstallSkills(
  options: { global?: boolean; project?: boolean; dryRun?: boolean; root?: string } = {},
): Promise<string[]> {
  const targetGlobal = options.global ?? !options.project;
  const targetProject = options.project ?? false;
  const statuses = await skillStatus(options.root);
  const output: string[] = [];
  for (const status of statuses) {
    const targets = [
      ...(targetGlobal && status.global ? [status.globalPath] : []),
      ...(targetProject && status.project ? [status.projectPath] : []),
    ];
    for (const target of targets) {
      if (options.dryRun) output.push('would uninstall ' + status.name + ' <- ' + target);
      else {
        await rm(target, { recursive: true, force: true });
        output.push('uninstalled ' + status.name + ' <- ' + target);
      }
    }
  }
  return output;
}
