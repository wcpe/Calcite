import { z } from 'zod';
import { background, clientName, timeoutSeconds, tool, type ToolContext } from './shared.js';

/** The inventory, containers and crafting. */
export function registerItemTools({ server, manager, tasks }: ToolContext): void {
  tool(
    server,
    'get_inventory',
    {
      title: 'Inventory',
      description: 'Non-empty inventory slots (0-8 hotbar, 9-35 main, 36-39 armor, 40 offhand) and the selected hotbar slot.',
      inputSchema: { client: clientName },
    },
    async ({ client }) => manager.resolve(client).inventory(),
  );

  tool(
    server,
    'get_item',
    {
      title: 'Item details',
      description:
        "One stack with the tooltip lines the client shows on hover: enchantments, lore, attributes, potion effects. slot is an inventory slot (0-8 hotbar, 9-35 main, 36-39 armor, 40 offhand; default: the held item); with inventory false it is a window slot of the open container (an item's menuSlot).",
      inputSchema: {
        client: clientName,
        slot: z.number().int().min(0).optional().describe('Inventory slot, default: the selected hotbar slot'),
        inventory: z.boolean().default(true).describe('slot is an inventory slot rather than a window slot'),
      },
    },
    async ({ client, slot, inventory }) => manager.resolve(client).item(slot, { inventory }),
  );

  tool(
    server,
    'select_slot',
    {
      title: 'Select hotbar slot',
      description: 'Selects hotbar slot 0-8 (the held item).',
      inputSchema: { client: clientName, slot: z.number().int().min(0).max(8) },
    },
    async ({ client, slot }) => manager.resolve(client).selectSlot(slot),
  );

  tool(
    server,
    'craft',
    {
      title: 'Craft an item',
      description:
        'Crafts an item from ingredients in the inventory through the recipe book. 2×2 recipes use the inventory grid; bigger ones need a crafting table within reach (opened and closed automatically). Only recipes the player has unlocked are known — they unlock on first picking up an ingredient.',
      inputSchema: {
        client: clientName,
        item: z.string().min(1).describe('Item id, e.g. "oak_planks" or "minecraft:stick"'),
        count: z
          .number()
          .int()
          .positive()
          .max(64 * 36)
          .default(1)
          .describe('How many items to make (recipes making several may give a few more)'),
        background,
        timeoutSeconds: timeoutSeconds(30),
      },
    },
    async ({ client, item, count, background: bg, timeoutSeconds: seconds }) => {
      const target = manager.resolve(client);
      return tasks.run(target, 'craft', bg, () => target.craft(item, { count, timeoutMs: seconds * 1000 }));
    },
  );

  tool(
    server,
    'get_container',
    {
      title: 'Open container',
      description:
        'The open container (chest, barrel, furnace, villager trades...) with its non-empty slots; slots 0..containerSlots-1 are the container, the rest the player inventory. Furnaces also report lit, progress and fuel. waitSeconds waits for one to open, e.g. right after use on a chest.',
      inputSchema: { client: clientName, waitSeconds: z.number().min(0).max(30).default(0) },
    },
    async ({ client, waitSeconds }) => manager.resolve(client).container({ waitMs: waitSeconds * 1000 }),
  );

  tool(
    server,
    'transfer',
    {
      title: 'Move items',
      description:
        'Moves items of one kind between the open container and the inventory. Without count and slot whole stacks are shift-clicked and the game picks the slots (a furnace takes fuel into its fuel slot and ores into its input); otherwise up to count items go into slot (or the first slots that take them). For a furnace: slot 0 input, 1 fuel, 2 output.',
      inputSchema: {
        client: clientName,
        item: z.string().min(1).describe('Item id, e.g. "coal"'),
        to: z.enum(['container', 'inventory']).default('container'),
        count: z.number().int().positive().optional(),
        slot: z.number().int().nonnegative().optional().describe('Target menu slot'),
      },
    },
    async ({ client, item, ...opts }) => manager.resolve(client).transfer(item, opts),
  );

  tool(
    server,
    'click_slot',
    {
      title: 'Click a container slot',
      description:
        'Clicks a slot of the open container (or of the inventory when none is open) and returns the new contents. slot is a window slot (menuSlot in get_inventory/get_container; the offhand is 45 in the inventory window); with inventory true it is an inventory slot number (0-8 hotbar, 9-35 main, 36-39 armor, 40 offhand). mode: pickup (button 0 left / 1 right), quick_move (shift click: move the stack between container and inventory), swap (button = hotbar slot 0-8, 40 offhand), throw (button 1 = whole stack), clone, quick_craft, pickup_all. Slot -999 clicks outside (drops the carried stack).',
      inputSchema: {
        client: clientName,
        slot: z.number().int().min(-999),
        inventory: z.boolean().default(false).describe('slot is an inventory slot number rather than a window slot'),
        button: z.number().int().min(0).max(40).default(0),
        mode: z.enum(['pickup', 'quick_move', 'swap', 'clone', 'throw', 'quick_craft', 'pickup_all']).default('pickup'),
      },
    },
    async ({ client, slot, inventory, button, mode }) => manager.resolve(client).click(slot, { button, mode, inventory }),
  );

  tool(
    server,
    'close_container',
    { title: 'Close container', description: 'Closes the open container or screen.', inputSchema: { client: clientName } },
    async ({ client }) => {
      await manager.resolve(client).closeContainer();
      return 'closed';
    },
  );

  tool(
    server,
    'get_gui',
    {
      title: 'Open screen',
      description:
        'The open screen (custom UIs included, beyond containers): its class plus window and gui-scale dimensions needed to aim click_gui or hover_gui. screen is null when no screen is open.',
      inputSchema: { client: clientName },
    },
    async ({ client }) => manager.resolve(client).gui(),
  );

  tool(
    server,
    'click_gui',
    {
      title: 'Click the open screen',
      description:
        'Left/right-clicks the open screen at window pixel x/y (the same space screenshots use) as a press+release pair; gui-scale conversion happens inside the client. Reaches custom screens whose buttons are no container slots — aim straight off a screenshot. Fails with no_screen when no screen is open.',
      inputSchema: {
        client: clientName,
        x: z.number().describe('Window pixel x (screenshot space)'),
        y: z.number().describe('Window pixel y (screenshot space)'),
        button: z.number().int().min(0).max(2).default(0).describe('Mouse button: 0 left, 1 right, 2 middle'),
      },
    },
    async ({ client, x, y, button }) => manager.resolve(client).clickGui(x, y, { button }),
  );

  tool(
    server,
    'hover_gui',
    {
      title: 'Hover over the open screen',
      description:
        "Moves the pointer over the open screen at window pixel x/y without clicking, feeding the screen's own mouseMoved chain so hover-only state such as item tooltips and button highlights updates; gui-scale conversion happens inside the client. Aim straight off a screenshot. Fails with no_screen when no screen is open.",
      inputSchema: {
        client: clientName,
        x: z.number().describe('Window pixel x (screenshot space)'),
        y: z.number().describe('Window pixel y (screenshot space)'),
      },
    },
    async ({ client, x, y }) => manager.resolve(client).moveGui(x, y),
  );

  tool(
    server,
    'key_gui',
    {
      title: 'Press a key inside the open screen',
      description:
        'Feeds a key press+release into the open screen\'s own key event chain — unlike keypress, which injects the gameplay key-mapping edge that open screens never read. The inventory closes on its toggle key ("e"), every screen closes on "escape". key is a GLFW name case-insensitively (escape, enter, tab, space, a-z, 0-9, f1-f12, arrows) or a raw key code as a decimal string. Fails with no_screen when no screen is open.',
      inputSchema: {
        client: clientName,
        key: z.string().min(1).describe('GLFW key name or raw decimal key code, e.g. "escape" or "e"'),
      },
    },
    async ({ client, key }) => manager.resolve(client).keyGui(key),
  );

  tool(
    server,
    'type_gui',
    {
      title: 'Type text into the open screen',
      description:
        "Types text into the open screen (chat input, anvil rename, search boxes) through the screen's character event chain, one event per character like a real keyboard. Fails with no_screen when no screen is open.",
      inputSchema: {
        client: clientName,
        text: z.string().min(1).max(256).describe('Text to type'),
      },
    },
    async ({ client, text }) => manager.resolve(client).typeGui(text),
  );

  tool(
    server,
    'drop_item',
    {
      title: 'Drop item',
      description: 'Drops one item, or the whole stack, from the selected hotbar slot.',
      inputSchema: { client: clientName, all: z.boolean().default(false) },
    },
    async ({ client, all }) => manager.resolve(client).drop({ all }),
  );
}
