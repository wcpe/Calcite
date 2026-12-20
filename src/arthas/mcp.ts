import { z } from 'zod';
import type { Client } from '../client.js';
import { CalciteError } from '../types.js';
import { clientName, timeoutSeconds, tool, type ToolContext } from '../mcp/shared.js';

/** Class and method patterns Arthas accepts ("*" wildcards, e.g. "*Minecraft" or "get*"). */
const className = z
  .string()
  .min(1)
  .describe('Runtime class or pattern, or an exact official class name. Exact official names are translated automatically');
const methodName = z.string().optional().describe('Method name or pattern, e.g. "tick" or "get*"; omit for every method');
const expression = z.string().optional().describe('OGNL expression, e.g. "{params, returnObj, throwExp}"');
const maxMatches = z.number().int().positive().max(100).default(1).describe('Stop after this many matches');
const expandLevel = z.number().int().min(1).max(4).optional().describe('How deep to expand arguments and results');

/** Commands that rewrite bytecode at runtime; they need an explicit confirm. */
const DESTRUCTIVE = new Set(['redefine', 'retransform']);

/** The diagnostic console of the game's JVM, backed by an in-process Arthas. */
export function registerArthasTools({ server, manager }: ToolContext): void {
  tool(
    server,
    'arthas_status',
    {
      title: 'Arthas diagnostics state',
      description:
        'Whether Arthas is installed and running in the game JVM, its version, and the commands still running. Arthas opens no port: everything goes through the probe.',
      inputSchema: { client: clientName },
    },
    async ({ client }) => manager.resolve(client).arthasStatus(),
  );

  tool(
    server,
    'arthas_map_name',
    {
      title: 'Translate an official name',
      description:
        'The vanilla client is obfuscated, so Arthas needs runtime names: net.minecraft.client.Minecraft is "gfj" and its getFps() is "s()". Give an official class (and optionally a method) to get the runtime names. A name that does not resolve returns the closest matches.',
      inputSchema: {
        client: clientName,
        className: z.string().min(1).describe('Official class name (net.minecraft.client.Minecraft) or a fragment such as "Minecraft"'),
        methodName: z.string().optional().describe('Official method name, e.g. "getFps"'),
        limit: z.number().int().positive().max(100).default(20).describe('Most matches to return when the class does not resolve'),
      },
    },
    async ({ client, className, methodName, limit }) => manager.resolve(client).arthasMapped(className, { methodName, limit }),
  );

  tool(
    server,
    'arthas_execute',
    {
      title: 'Run an Arthas command',
      description: `Runs any Arthas command in the game's JVM and returns its structured results, e.g. "thread", "jvm", "memory", "sc -d <class>", "jad <class>", "sysprop", "dashboard -n 1", "getstatic <class> <field>", "heapdump <file>".
Returns a taskId at once; pass waitMs to block for the result, or follow it with arthas_task_output. ${[...DESTRUCTIVE].join('/')} also need confirm: true.`,
      inputSchema: {
        client: clientName,
        command: z.string().min(1).describe('Full Arthas command line'),
        confirm: z.boolean().default(false).describe('Required for commands that rewrite bytecode (redefine, retransform)'),
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000).describe('How long to wait for the result'),
      },
    },
    async ({ client, command, confirm, timeoutSeconds: seconds, waitMs }) => {
      const base = command.trim().split(/\s+/, 1)[0];
      if (DESTRUCTIVE.has(base) && !confirm) {
        throw new CalciteError(
          'confirm_required',
          `"${base}" rewrites the running game's bytecode; call it again with confirm: true if that is intended`,
        );
      }
      return manager.resolve(client).arthasExec(command, { timeoutMs: seconds * 1000, waitMs });
    },
  );

  tool(
    server,
    'arthas_task_output',
    {
      title: 'Read Arthas task output',
      description: "A slice of a task's rendered output. Read again with nextOffset to get the rest.",
      inputSchema: {
        client: clientName,
        taskId: z.string().min(1),
        offset: z.number().int().min(0).default(0),
      },
    },
    async ({ client, taskId, offset }) => manager.resolve(client).arthasOutput(taskId, { offset }),
  );

  tool(
    server,
    'arthas_tasks',
    {
      title: 'Arthas tasks',
      description: 'Every Arthas task of this client, newest last, with state and results of the finished ones.',
      inputSchema: { client: clientName },
    },
    async ({ client }) => manager.resolve(client).arthasTasks(),
  );

  tool(
    server,
    'arthas_task_cancel',
    {
      title: 'Cancel an Arthas task',
      description: 'Interrupts a running Arthas task (a watch that no longer matters, a trace that never matches).',
      inputSchema: { client: clientName, taskId: z.string().min(1) },
    },
    async ({ client, taskId }) => manager.resolve(client).arthasCancel(taskId),
  );

  tool(
    server,
    'arthas_watch',
    {
      title: 'Watch a method',
      description:
        'Observes calls to a method: arguments, return value and thrown exception. Exact official class names are translated automatically, e.g. className "net.minecraft.client.Minecraft", methodName "tick", expression "{params, returnObj}".',
      inputSchema: {
        client: clientName,
        className,
        methodName,
        expression,
        maxMatches,
        expandLevel,
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(15_000),
      },
    },
    async ({ client, ...args }) => observe('watch', client, args, manager),
  );

  tool(
    server,
    'arthas_trace',
    {
      title: 'Trace a method',
      description: 'Shows the call path into a method with the time spent in each call. Finds what invokes a method.',
      inputSchema: {
        client: clientName,
        className,
        methodName: z.string().min(1).describe('Method name or pattern'),
        expression,
        maxMatches,
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(15_000),
      },
    },
    async ({ client, ...args }) => observe('trace', client, args, manager),
  );

  tool(
    server,
    'arthas_stack',
    {
      title: 'Stack trace of a method call',
      description: 'Prints the stack when a method is called: who reached it and through what path.',
      inputSchema: {
        client: clientName,
        className,
        methodName: z.string().min(1),
        maxMatches,
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(15_000),
      },
    },
    async ({ client, ...args }) => observe('stack', client, args, manager),
  );

  tool(
    server,
    'arthas_monitor',
    {
      title: 'Monitor method calls',
      description: 'Aggregates calls to a method over time: how often it is called and how long it takes.',
      inputSchema: {
        client: clientName,
        className,
        methodName,
        maxMatches,
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(15_000),
      },
    },
    async ({ client, ...args }) => observe('monitor', client, args, manager),
  );

  tool(
    server,
    'arthas_tt',
    {
      title: 'Record method calls',
      description: 'Time tunnel: records the calls to a method so their arguments and results can be replayed later with "tt -i <index>".',
      inputSchema: {
        client: clientName,
        className,
        methodName: z.string().min(1),
        maxMatches,
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(15_000),
      },
    },
    async ({ client, ...args }) => observe('tt', client, args, manager),
  );

  tool(
    server,
    'arthas_ognl',
    {
      title: 'Evaluate OGNL',
      description:
        'Evaluates an OGNL expression inside the game JVM, with static access to any loaded class: e.g. "@net.minecraft.client.Minecraft@getInstance()". Reads live state nothing else exposes.',
      inputSchema: {
        client: clientName,
        expression: z.string().min(1).describe('OGNL expression, e.g. "@java.lang.System@getProperty(\'java.version\')"'),
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000),
      },
    },
    async ({ client, expression: expr, timeoutSeconds: seconds, waitMs }) =>
      manager.resolve(client).arthasOgnl(expr, { timeoutMs: seconds * 1000, waitMs }),
  );

  tool(
    server,
    'arthas_jad',
    {
      title: 'Decompile a class',
      description: 'Decompiles a loaded class back to Java source. The way to read how a game or mod class is actually implemented.',
      inputSchema: {
        client: clientName,
        className,
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000),
      },
    },
    async ({ client, className: name, timeoutSeconds: seconds, waitMs }) => {
      const instance = manager.resolve(client);
      const mapped = await mapTarget(instance, { className: name });
      return instance.arthasExec(`jad ${mapped.className}`, { timeoutMs: seconds * 1000, waitMs });
    },
  );

  tool(
    server,
    'arthas_search_class',
    {
      title: 'Search classes',
      description:
        'Finds loaded classes whose name matches a pattern and shows their class loader. Answers "is this class here, and from which jar".',
      inputSchema: {
        client: clientName,
        className,
        detail: z.boolean().default(false).describe('Include fields, methods and the code source'),
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000),
      },
    },
    async ({ client, className: name, detail, timeoutSeconds: seconds, waitMs }) => {
      const instance = manager.resolve(client);
      const mapped = await mapTarget(instance, { className: name });
      return instance.arthasExec(`sc ${detail ? '-d ' : ''}${mapped.className}`, { timeoutMs: seconds * 1000, waitMs });
    },
  );

  tool(
    server,
    'arthas_search_method',
    {
      title: 'Search methods',
      description: 'Finds methods of a class by name pattern, with their signature and modifiers.',
      inputSchema: {
        client: clientName,
        className,
        methodName: z.string().optional().describe('Method pattern, e.g. "get*"; omit for all'),
        detail: z.boolean().default(true).describe('Include the full signature and modifiers'),
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000),
      },
    },
    async ({ client, className: name, methodName: method, detail, timeoutSeconds: seconds, waitMs }) => {
      const instance = manager.resolve(client);
      const mapped = await mapTarget(instance, { className: name, methodName: method });
      const command = `sm ${detail ? '-d ' : ''}${mapped.className}${mapped.methodName ? ` ${mapped.methodName}` : ''}`;
      return instance.arthasExec(command, { timeoutMs: seconds * 1000, waitMs });
    },
  );

  tool(
    server,
    'arthas_thread',
    {
      title: 'Threads',
      description:
        'Threads of the game JVM: with top the busiest ones with their stacks, with a state filter (RUNNABLE, BLOCKED, ...), or one thread by id. The first place to look when the game hangs.',
      inputSchema: {
        client: clientName,
        top: z.number().int().positive().max(20).optional().describe('Show the N busiest threads'),
        state: z.string().optional().describe('Only threads in this state, e.g. BLOCKED'),
        id: z.number().int().optional().describe('One thread by id'),
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000),
      },
    },
    async ({ client, top, state, id, timeoutSeconds: seconds, waitMs }) => {
      const parts = ['thread'];
      if (top !== undefined) parts.push('-n', String(top));
      if (id !== undefined) parts.push(String(id));
      if (state) parts.push('-state', state);
      return manager.resolve(client).arthasExec(parts.join(' '), { timeoutMs: seconds * 1000, waitMs });
    },
  );

  tool(
    server,
    'arthas_memory',
    {
      title: 'Memory',
      description: 'Heap and non-heap pools with used/committed/max, plus garbage collector counts and times.',
      inputSchema: {
        client: clientName,
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000),
      },
    },
    async ({ client, timeoutSeconds: seconds, waitMs }) =>
      manager.resolve(client).arthasExec('memory', { timeoutMs: seconds * 1000, waitMs }),
  );

  tool(
    server,
    'arthas_reset',
    {
      title: 'Undo class enhancements',
      description:
        'Removes every Arthas enhancement (watch, trace, tt, ...) from the loaded classes. Run this after observing to restore the original bytecode.',
      inputSchema: {
        client: clientName,
        confirm: z.boolean().default(false).describe('Must be true: this retransforms classes back'),
        timeoutSeconds: timeoutSeconds(30, 600),
        waitMs: z.number().int().min(0).max(300_000).default(20_000),
      },
    },
    async ({ client, confirm, timeoutSeconds: seconds, waitMs }) => {
      if (!confirm) throw new CalciteError('confirm_required', 'Pass confirm: true to reset every Arthas enhancement');
      return manager.resolve(client).arthasExec('reset', { timeoutMs: seconds * 1000, waitMs });
    },
  );

  tool(
    server,
    'arthas_stop',
    {
      title: 'Stop Arthas',
      description: 'Stops the diagnostics runtime: cancels its tasks, undoes enhancements and releases its class loader.',
      inputSchema: { client: clientName },
    },
    async ({ client }) => manager.resolve(client).arthasStop(),
  );
}

/** Shared handler for the observe tools, which all take the same arguments. */
async function observe(
  kind: 'watch' | 'trace' | 'stack' | 'monitor' | 'tt',
  client: string | undefined,
  args: {
    className: string;
    methodName?: string;
    expression?: string;
    maxMatches?: number;
    expandLevel?: number;
    timeoutSeconds: number;
    waitMs: number;
  },
  manager: ToolContext['manager'],
): Promise<unknown> {
  const { timeoutSeconds: seconds, waitMs, ...target } = args;
  const instance = manager.resolve(client);
  const mapped = await mapTarget(instance, target);
  return instance.arthasObserve(kind, mapped, { timeoutMs: seconds * 1000, waitMs });
}

/** Converts an exact official class and method name before sending a specialized command to Arthas. */
async function mapTarget(client: Client, target: { className: string; methodName?: string }): Promise<typeof target> {
  if (target.className.includes('*')) return target;
  const mapped = await client.arthasMapped(target.className, { methodName: target.methodName });
  if (!mapped.resolved || !mapped.runtimeClass) return target;
  let methodName = target.methodName;
  if (methodName && !methodName.includes('*') && mapped.runtimeMethods?.length === 1) {
    const method = mapped.runtimeMethods[0];
    methodName = typeof method === 'string' ? method : method.runtimeName;
  }
  return { className: mapped.runtimeClass, ...(methodName ? { methodName } : {}) };
}
