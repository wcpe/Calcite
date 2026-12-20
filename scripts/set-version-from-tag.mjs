import { readFileSync, writeFileSync } from 'node:fs';

const tag = String(process.env.RELEASE_TAG ?? '').trim();
const match =
  /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/.exec(
    tag,
  );
if (!match) throw new Error(`RELEASE_TAG must use the form vMAJOR.MINOR.PATCH, got "${tag}"`);

const version = match[1];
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
