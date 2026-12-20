import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const checkout = fileURLToPath(new URL('../', import.meta.url));
const npm = process.env.npm_execpath;
assert.ok(npm, 'Use npm run check:global from the Calcite checkout.');
const globalRoot = execFileSync(process.execPath, [npm, 'root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const pkg = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8'));
const installed = join(globalRoot, pkg.name);
const cli = join(installed, 'dist', 'cli.js');
assert.ok(existsSync(cli), 'Global Calcite CLI missing. Run npm run dev:global.');
const globalPackage = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
assert.equal(globalPackage.name, pkg.name);
assert.equal(globalPackage.version, pkg.version);
const windows = process.platform === 'win32';
const command = (process.env.PATH ?? '')
  .split(delimiter)
  .filter(Boolean)
  .map((folder) => resolve(folder, windows ? 'calcite.cmd' : 'calcite'))
  .find((file) => existsSync(file));
assert.ok(command, 'Add the npm global bin directory to PATH.');
const expected = windows ? join(dirname(globalRoot), 'calcite.cmd') : cli;
assert.equal(realpathSync(command), realpathSync(expected), 'Another Calcite installation takes precedence on PATH.');
if (windows) {
  const shim = readFileSync(command, 'utf8').replaceAll('\\', '/');
  assert.ok(shim.includes(`/node_modules/${pkg.name}/dist/cli.js`), 'Global command points to a different package.');
}

const files = [
  'dist/index.js',
  'dist/cli.js',
  'dist/client.js',
  'dist/mcp/index.js',
  'vendor/calcite-probe.jar',
  'vendor/calcite-hmc-agent.jar',
];
for (const file of files) {
  assert.ok(readFileSync(join(installed, file)).equals(readFileSync(join(checkout, file))), `Global artifact differs: ${file}`);
}

const client = new Client({ name: 'calcite-global-check', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], stderr: 'inherit' });
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const names = new Set(tools.map((tool) => tool.name));
  for (const name of ['launch_client', 'get_state', 'get_gui', 'click_gui', 'key_gui', 'type_gui', 'list_extensions', 'call_extension']) {
    assert.ok(names.has(name), `Global MCP server is missing ${name}`);
  }
  const result = await client.callTool({ name: 'list_clients', arguments: {} });
  assert.ok(!result.isError);
  assert.deepEqual(JSON.parse(result.content[0].text), []);
  const linked = realpathSync(installed) === realpathSync(checkout);
  console.log(`Calcite global ${linked ? 'link' : 'copy'}: ${files.length} artifacts match, ${names.size} MCP tools, no clients started.`);
} finally {
  await client.close();
}
