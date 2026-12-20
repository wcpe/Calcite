import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

interface McpMessage {
  id?: number;
  result?: { tools?: { name: string; description?: string; inputSchema: unknown }[] };
  error?: { message?: string };
}

function request(child: ReturnType<typeof spawn>, method: string, params: unknown, id: number): Promise<McpMessage> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('MCP schema request timed out: ' + method)), 15_000);
    const stdout = child.stdout;
    const stdin = child.stdin;
    if (!stdout || !stdin) {
      clearTimeout(timeout);
      reject(new Error('MCP child process does not have piped stdio'));
      return;
    }
    const input = createInterface({ input: stdout });
    input.on('line', (line) => {
      try {
        const message = JSON.parse(line) as McpMessage;
        if (message.id !== id) return;
        clearTimeout(timeout);
        input.close();
        if (message.error) reject(new Error(message.error.message ?? 'MCP request failed'));
        else resolve(message);
      } catch {
        // Ignore non-protocol output. MCP stdout must contain JSON lines.
      }
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      input.close();
      reject(error);
    });
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

export async function listSchemas(tool?: string): Promise<unknown> {
  const cli = fileURLToPath(import.meta.url).replace(/schema\.js$/, 'cli.js');
  const child = spawn(process.execPath, [cli, 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const stdin = child.stdin;
  try {
    await request(
      child,
      'initialize',
      { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'calcite-schema', version: '1' } },
      1,
    );
    stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const reply = await request(child, 'tools/list', {}, 2);
    const tools = reply.result?.tools ?? [];
    if (!tool) return tools;
    const found = tools.find((item) => item.name === tool);
    if (!found) throw new Error('Unknown MCP tool: ' + tool);
    return found;
  } finally {
    stdin.end();
    child.kill();
  }
}
