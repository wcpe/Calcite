import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../dist/mcp/index.js';
import { tempDir } from './helpers.mjs';

/** An MCP client connected in memory to a fresh server whose Calcite home is a temporary directory. */
async function connected(t) {
  const saved = process.env.CALCITE_HOME;
  process.env.CALCITE_HOME = await tempDir(t, 'calcite-mcp-');
  t.after(() => (saved === undefined ? delete process.env.CALCITE_HOME : (process.env.CALCITE_HOME = saved)));
  const { server, manager } = createMcpServer();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const mcp = new Client({ name: 'test', version: '0' });
  await mcp.connect(clientSide);
  t.after(async () => {
    await mcp.close();
    await manager.stopAll();
  });
  const call = async (name, args = {}) => {
    const r = await mcp.callTool({ name, arguments: args });
    return { error: r.isError === true, text: r.content.map((c) => c.text).join('\n') };
  };
  return { mcp, call };
}

test('every tool is documented and has an object schema', async (t) => {
  const { mcp } = await connected(t);
  const instructions = mcp.getInstructions() ?? '';
  assert.match(instructions, /launch_client/);
  const { tools } = await mcp.listTools();
  assert.ok(tools.length >= 30, `${tools.length} tools`);
  const names = new Set(tools.map((x) => x.name));
  for (const name of [
    'launch_client',
    'stop_client',
    'get_state',
    'surroundings',
    'walk_to',
    'craft',
    'wait_for',
    'account_list',
    'get_gui',
    'click_gui',
    'hover_gui',
    'key_gui',
    'type_gui',
  ]) {
    assert.ok(names.has(name), `missing ${name}`);
  }
  const launchTool = tools.find((x) => x.name === 'launch_client');
  assert.ok(launchTool?.inputSchema?.properties?.gpu, 'launch_client should expose gpu option');
  assert.ok(launchTool?.inputSchema?.properties?.offlineRender, 'launch_client should expose offlineRender option');
  for (const x of tools) {
    assert.match(x.name, /^[a-z_]+$/, x.name);
    assert.ok(x.title && x.description.length > 10, `${x.name} needs a title and a description`);
    assert.equal(x.inputSchema.type, 'object', x.name);
  }
  // every tool the instructions mention exists
  for (const [, name] of instructions.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)) assert.ok(names.has(name), `instructions mention ${name}`);
});

test('tools report failures as tool errors with a code', async (t) => {
  const { call } = await connected(t);
  assert.deepEqual(await call('list_clients'), { error: false, text: '[]' });
  const state = await call('get_state');
  assert.equal(state.error, true);
  assert.match(state.text, /^\[\w+\] /);
  const stop = await call('stop_client', { client: 'nobody' });
  assert.equal(stop.error, true);
  assert.match(stop.text, /nobody/);
  const invalid = await call('launch_client', { name: 'bad name!' });
  assert.equal(invalid.error, true);
  assert.match(invalid.text, /name/);
});

test('account tools work against an empty store', async (t) => {
  const { call } = await connected(t);
  const list = await call('account_list');
  assert.equal(list.error, false);
  assert.deepEqual(JSON.parse(list.text), []);
  assert.deepEqual(await call('account_remove', { account: 'ghost' }), {
    error: true,
    text: '[unknown_account] No stored account named "ghost"',
  });
});

test('visual review registers both templates, shares only approved media in metadata and rejects changed cards', async (t) => {
  const { mcp, call } = await connected(t);
  const tool = (await mcp.listTools()).tools.find((t) => t.name === 'show_visual_review');
  const card = tool._meta.ui.resourceUri;
  assert.equal(card, tool._meta['openai/outputTemplate']);
  for (const role of ['card', 'modal']) {
    const uri = card.replace('review-card-', 'review-' + role + '-');
    const {
      contents: [resource],
    } = await mcp.readResource({ uri });
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
    assert.ok(resource.text.includes('data-host="' + role + '"'));
    assert.ok(resource.text.includes('data-modal="' + card.replace('review-card-', 'review-modal-') + '"'));
    assert.match(resource.text, /requestModal\(/);
    assert.match(resource.text, /ui\/download-file/);
  }
  const dir = join(process.env.CALCITE_HOME, 'review-cards');
  await mkdir(dir);
  const video = { title: 'private review text', video: 'data:video/mp4;base64,YWJj', trials: [{ label: '回放' }] };
  const payload = JSON.stringify(video);
  const reviewId = createHash('sha256').update(payload).digest('hex');
  const file = join(dir, reviewId + '.json');
  assert.ok((await call(tool.name, { reviewId: '../file' })).error);
  assert.ok((await call(tool.name, { reviewId })).error);
  await writeFile(file, payload);
  const r = await mcp.callTool({ name: tool.name, arguments: { reviewId } });
  assert.deepEqual(r.structuredContent, { reviewId });
  assert.doesNotMatch(JSON.stringify(r.content), /private review text/);
  assert.deepEqual(r._meta.calciteReview, JSON.parse(payload));
  await writeFile(file, payload + ' ');
  assert.ok((await call(tool.name, { reviewId })).error);

  const image = 'data:image/png;base64,YWJj';
  const legacyCard = async (data) => {
    const old = JSON.stringify(data);
    const id = createHash('sha256').update(old).digest('hex');
    await writeFile(join(dir, id + '.json'), old);
    return mcp.callTool({ name: tool.name, arguments: { reviewId: id } });
  };
  for (const src of [null, undefined, image]) {
    const rejected = await legacyCard({ video: src, trials: [{ frames: [{ file: image }] }] });
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, /仅支持视频/);
    assert.doesNotMatch(JSON.stringify(rejected), /data:image/);
  }
  const oldVideo = await legacyCard({ ...video, stills: [image], trials: [{ ...video.trials[0], frames: [] }] });
  assert.deepEqual(oldVideo._meta.calciteReview, video);
});
