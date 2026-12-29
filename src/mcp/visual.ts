import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ToolContext } from './shared.js';

const mimeType = 'text/html;profile=mcp-app';
const card = 'ui://calcite/review-card-v2.html';
const modal = 'ui://calcite/review-modal-v2.html';

const videoCard = z
  .object({
    video: z.string().regex(/^data:video\/mp4;base64,./),
    webm: z
      .string()
      .regex(/^data:video\/webm;base64,./)
      .optional(),
    trials: z.array(z.object({}).passthrough()).min(1),
  })
  .passthrough();

// 模板只包含播放器。媒体只由用户选择的卡片提供，不能通过工具读取任意路径。
export function registerVisualTools({ server, paths }: ToolContext) {
  for (const [name, uri] of [
    ['card', card],
    ['modal', modal],
  ] as const) {
    server.registerResource('calcite-review-' + name, uri, { mimeType }, async () => {
      const html = await readFile(new URL('../../scripts/visual/review.html', import.meta.url), 'utf8');
      const page = html.replace('<body>', `<body data-host="${name}" data-modal="${modal}">`);
      return {
        contents: [
          { uri, mimeType, text: page, _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } } },
        ],
      };
    });
  }
  server.registerTool(
    'show_visual_review',
    {
      title: '在 MCP 宿主中展示视频验收卡片',
      description:
        'Only for explicit requests for an MCP video widget or host modal. Otherwise embed video cards from cards.json inline[].file when defaultDisplay is inline. Pass one approved host[].reviewId from visual render --card. Screenshot reports have no cards.',
      inputSchema: { reviewId: z.string().regex(/^[a-f0-9]{64}$/) },
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      _meta: { ui: { resourceUri: card, visibility: ['model', 'app'] }, 'openai/outputTemplate': card, 'openai/widgetAccessible': true },
    },
    async ({ reviewId }) => {
      try {
        const folder = join(await realpath(paths.home), 'review-cards');
        const file = join(folder, reviewId + '.json');
        const info = await lstat(file);
        if (!info.isFile() || info.size > 12 * 1024 * 1024 || (await realpath(file)) !== file) throw Error();
        const payload = await readFile(file);
        if (createHash('sha256').update(payload).digest('hex') !== reviewId) throw Error();
        const parsed = videoCard.safeParse(JSON.parse(payload.toString('utf8')));
        if (!parsed.success)
          return { isError: true, content: [{ type: 'text' as const, text: '仅支持视频验收卡片。纯截图请打开完整报告 index.html。' }] };
        // 旧视频缓存可能附有步骤缩略图，保留原来的 ID，读取时仅交付视频。
        const review = parsed.data;
        delete review.stills;
        delete review.media;
        for (const trial of review.trials) delete trial.frames;
        return {
          content: [
            { type: 'text' as const, text: '已读取视频卡片。若客户端无法显示，请按 cards.json 中对应的 host[].file 打开独立卡片。' },
          ],
          structuredContent: { reviewId },
          _meta: { calciteReview: review },
        };
      } catch {
        return { isError: true, content: [{ type: 'text' as const, text: '验收卡片不存在或已更改。请从本地已核对的素材重新生成卡片。' }] };
      }
    },
  );
}
