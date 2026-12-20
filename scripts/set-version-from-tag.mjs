import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const tag = process.env.RELEASE_TAG ?? '';
const tagMatch = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?)$/.exec(tag);
if (!tagMatch || tagMatch[2]?.split('.').some((part) => /^0\d+$/.test(part))) {
  throw new Error(`RELEASE_TAG must be an npm version tag such as v0.7.0 or v0.8.0-beta.1, got "${tag}"`);
}
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== tag) {
  throw new Error(`GitHub tag "${process.env.GITHUB_REF_NAME}" does not match "${tag}"`);
}

const version = tagMatch[1];
const prerelease = Boolean(tagMatch[2]);
const distTag = process.env.INPUT_DIST_TAG?.trim() || (prerelease ? 'next' : 'latest');
if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(distTag)) throw new Error('Invalid npm dist-tag');

const packageFile = 'package.json';
const lockFile = 'package-lock.json';
const pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
const lock = JSON.parse(readFileSync(lockFile, 'utf8'));

pkg.version = version;
lock.version = version;
if (lock.packages?.['']) lock.packages[''].version = version;

writeFileSync(packageFile, JSON.stringify(pkg, null, 2) + '\n');
writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
console.log(`Using version ${version} from Git tag ${tag}`);

if (process.argv.includes('--release')) {
  // Match the entire heading token so a stable release never picks up its prerelease notes.
  const section = readFileSync('CHANGELOG.md', 'utf8')
    .split(/^##[ \t]+/m)
    .slice(1)
    .find((entry) => entry.split(/\s/, 1)[0] === version);
  const notes = section?.split('\n').slice(1).join('\n').trim() ?? '';
  if (notes) writeFileSync(join(process.env.RUNNER_TEMP, 'release-notes.md'), notes + '\n');
  const outputs = { version, tag, prerelease, dist_tag: distTag, has_notes: Boolean(notes) };
  for (const [name, value] of Object.entries(outputs)) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
