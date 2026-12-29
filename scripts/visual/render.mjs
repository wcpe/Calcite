/** 只处理本地文件。报告和空白编排器共用 review.html。 */
import { Command } from 'commander';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import { cardParts, compatibilityVideo, reportMedia, videoInfo } from './media.mjs';
import { parsePlan } from './plan.mjs';

const template = new URL('./review.html', import.meta.url);
const read = async (file) => parsePlan(file, await readFile(file, 'utf8'));
const valid = (condition, msg) => {
  if (!condition) throw Error(msg);
};
const time = (n) => Number.isSafeInteger(n) && n >= 0;
const text = (s) => typeof s === 'string' && s.trim();
async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
async function source(root, name) {
  valid(
    text(name) && !isAbsolute(name) && !name.includes(':') && !name.split(/[\\/]/).includes('..'),
    '素材须使用同目录或子目录的相对路径',
  );
  const path = join(root, name);
  const rel = relative(root, await realpath(path));
  valid(!isAbsolute(rel) && !rel.startsWith('..') && (await lstat(path)).isFile(), '素材路径越界或不是普通文件');
  return path;
}
async function pack(dir, names) {
  const zip = new yazl.ZipFile();
  const task = pipeline(zip.outputStream, createWriteStream(join(dir, 'evidence.zip'), { flags: 'wx' }));
  zip.on('error', (err) => zip.outputStream.destroy(err));
  for (const file of names) zip.addFile(join(dir, file), file, { compress: !/\.(mp4|webm|png|jpg|jpeg|webp)$/.test(file) });
  zip.end();
  await task;
}

// 轨迹只是采集器的可选附件，通用时间轴不需要游戏数据。
function metrics({ history: h, server, startMs, endMs }) {
  valid(
    Array.isArray(h) &&
      h.length >= 2 &&
      h.every(
        (r, i) =>
          Array.isArray(r) &&
          r.length >= 8 &&
          r.slice(0, 7).every(Number.isFinite) &&
          [0, 1].includes(r[7]) &&
          r[0] >= (h[i - 1]?.[0] ?? 0),
      ) &&
      h.at(-1)[0] <= endMs - startMs + 60,
    '轨迹无效、时钟倒退或超出片段范围',
  );
  const first = h[0],
    last = h.at(-1);
  const round = (n) => +n.toFixed(4);
  const dist = (p) => Math.hypot(p[1] - first[1], p[3] - first[3]);
  const pos = server?.pos;
  if (pos !== undefined) valid(Array.isArray(pos) && pos.length === 3 && pos.every(Number.isFinite), '服务端位置应有三个有限数值');
  return {
    deltaXYZ: [1, 2, 3].map((i) => round(last[i] - first[i])),
    peakVertical: round(h.reduce((v, r) => Math.max(v, r[2] - first[2]), 0)),
    peakHorizontal: round(h.reduce((v, r) => Math.max(v, dist(r)), 0)),
    endHorizontal: round(dist(last)),
    endPosError: pos ? Math.hypot(...pos.map((n, i) => n - last[i + 1])) : null,
    maxSampleGapMs: h.reduce((v, r, i) => (i ? Math.max(v, r[0] - h[i - 1][0]) : 0), 0),
  };
}
function annotate(t, entry = {}) {
  valid(
    entry && Object.keys(entry).every((k) => ['label', 'detail', 'note', 'verdict', 'shotMs', 'server', 'checks'].includes(k)),
    '不支持的附注字段',
  );
  if (entry.server) {
    valid(!Object.keys(entry.server).some((k) => Object.hasOwn(t.server ?? {}, k)), '附注不能覆盖采集时的服务端回执');
    entry = { ...entry, server: { ...t.server, ...entry.server } };
  }
  Object.assign(t, entry);
  valid(text(t.label), '缺少片段标题');
  const verdicts = ['通过', '失败', '未复现', '证据不足', '待核对'];
  valid(t.checks === undefined || Array.isArray(t.checks), 'checks 应为数组');
  t.checks = (t.checks ?? []).map((c) => (typeof c === 'string' ? { label: c } : c));
  valid(!t.checks.length || !t.verdict, '有检查项时请逐项给出结论');
  for (const c of [t, ...t.checks]) {
    valid(c && text(c.label) && (c.verdict === undefined || verdicts.includes(c.verdict)), '检查项名称或结论无效');
    valid(c.note === undefined || typeof c.note === 'string', '说明应为文字');
    if (c.atMs !== undefined) valid(time(c.atMs) && c.atMs < t.endMs - t.startMs, '检查点时刻超出片段范围');
  }
  if (t.cues !== undefined) {
    const unit = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
    valid(
      Array.isArray(t.cues) &&
        t.cues.every(
          (cue, i) =>
            cue &&
            time(cue.atMs) &&
            cue.atMs < t.endMs - t.startMs &&
            (!i || cue.atMs >= t.cues[i - 1].atMs) &&
            (cue.text === undefined || text(cue.text)) &&
            (cue.button === undefined || [1, 2, 3, 4, 5].includes(cue.button)) &&
            (cue.zoom === undefined || (unit(cue.x) && Number.isFinite(cue.zoom) && cue.zoom >= 1 && cue.zoom <= 3)) &&
            (cue.moveMs === undefined || (unit(cue.x) && time(cue.moveMs) && cue.moveMs <= cue.atMs)) &&
            ((unit(cue.x) && unit(cue.y)) || (cue.x === undefined && cue.y === undefined && cue.button === undefined && text(cue.text))),
        ),
      'cues 需按段内时间排序，包含文字或 0–1 的窗口坐标，zoom 为 1–3 倍，moveMs 不得超过 atMs',
    );
  }
  if (t.history !== undefined) t.metrics = metrics(t);
  else delete t.metrics;
  if (t.shotMs !== undefined) valid(time(t.shotMs) && t.shotMs < t.endMs - t.startMs, '截图时间须在本段内');
}

function timeline(run, notes, duration, recorded) {
  const ids = new Set();
  valid(text(run.title) && Array.isArray(run.trials) && run.trials.length, '缺少标题或片段');
  // YAML 别名可共享同一个对象，补全片段信息时分别处理。
  const rows = (run.trials = run.trials.map((t) => ({ ...t })));
  for (const [i, t] of rows.entries()) {
    if (!recorded) {
      t.id ??= 'step-' + (i + 1);
      t.startMs ??= duration ? (i === 0 ? 0 : rows[i - 1].endMs) : i * 1000;
      t.endMs ??= duration ? (rows[i + 1]?.startMs ?? duration) : t.startMs + 1000;
    }
    valid(typeof t.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(t.id) && !ids.has(t.id), '场景 ID 缺失、无效或重复');
    ids.add(t.id);
    valid(i === 0 || rows[i - 1].endMs <= t.startMs, '请按时间顺序排列片段，片段不可重叠');
    annotate(t, Object.hasOwn(notes, t.id) ? notes[t.id] : undefined);
  }
  valid(
    Object.keys(notes).every((k) => ids.has(k)),
    '附注中有找不到的场景 ID',
  );
  let last = 0;
  for (const t of [...rows, ...(run.gaps ?? [])].sort((a, b) => a.startMs - b.startMs)) {
    valid(
      time(t.startMs) && time(t.endMs) && last <= t.startMs && t.startMs < t.endMs && (!duration || t.endMs <= duration),
      '时间轴重叠或超过原片范围',
    );
    last = t.endMs;
  }
  return duration || last;
}

function fillPage(page, view) {
  const html = page.replace(
    /(id="report">)\s*null\s*(<\/script>)/,
    (_, start, end) => start + JSON.stringify(view).replaceAll('<', '\\u003c') + end,
  );
  valid(html !== page, 'HTML 模板中缺少报告数据位置');
  return html;
}

// 以实际交付的媒体为准。即使输入是原片，选择仅截图也不能把视频或截图发布为卡片。
async function card(page, view, out) {
  const manifest = { defaultDisplay: 'report', original: view.videoInfo, inline: [], host: [] };
  const path = join(out, 'cards.json');
  if (!view.video) {
    await writeFile(path, JSON.stringify(manifest, null, 2));
    console.log('cards.json · 仅截图，未生成视频卡片。请查看 index.html 和截图文件。');
    return;
  }
  const { resolvePaths } = await import('../../dist/paths.js');
  // 只打包视频与复核文案，不传截图、轨迹、日志或磁盘路径。
  const source = {
    title: view.title,
    summary: view.summary,
    compact: true,
    durationMs: view.durationMs,
    lowFps: view.trials.some((t) => t.gameFps?.status === 'low'),
    video: view.video,
    trials: [],
  };
  for (const t of view.trials) {
    const { label, startMs, endMs, verdict, note } = t;
    const checks = t.checks.map(({ label, note, verdict, atMs }) => ({ label, note, verdict, atMs }));
    const cues = t.cues?.map(({ atMs, x, y, text, button, zoom, moveMs }) => ({ atMs, x, y, text, button, zoom, moveMs }));
    source.trials.push({ label, startMs, endMs, verdict, note, checks, cues });
  }
  const dir = join(resolvePaths().home, 'review-cards');
  const limit = 1_000_000 - Buffer.byteLength(inlinePage(page, fillPage(page, {}))) - 1;
  for (const kind of ['inline', 'host']) {
    const host = kind === 'host',
      list = manifest[kind];
    try {
      if (host) await mkdir(dir, { recursive: true, mode: 0o700 });
      const budget = host ? 12 * 1024 ** 2 : limit;
      for await (const { result, startMs, endMs } of cardParts(out, source, budget, view.media, view.videoInfo)) {
        const file = (host ? 'card' : 'inline') + (list.length ? '-' + (list.length + 1) : '') + '.html';
        const html = fillPage(page, result);
        const item = {
          file,
          startMs,
          endMs,
          preview: !!result.preview,
          video: result.videoInfo,
          formats: result.webm ? ['mp4', 'webm'] : ['mp4'],
        };
        if (host) {
          const payload = JSON.stringify(result);
          const id = createHash('sha256').update(payload).digest('hex');
          const cache = join(dir, id + '.json');
          try {
            await writeFile(cache, payload, { flag: 'wx', mode: 0o600 });
          } catch (e) {
            if (e.code !== 'EEXIST' || !(await lstat(cache)).isFile() || (await digest(cache)) !== id) throw e;
          }
          await writeFile(join(out, file), html);
          item.reviewId = id;
        } else {
          const fragment = inlinePage(page, html);
          valid(Buffer.byteLength(fragment) < 1_000_000, '内联卡片超限');
          await writeFile(join(out, file), fragment);
        }
        list.push(item);
      }
    } catch (err) {
      if (host && !manifest.inline.length) throw err;
      list.length = 0;
      console.warn((host ? '可选的 MCP 卡片不可用。' : '内联预览不完整，请使用完整报告。') + err.message);
    }
  }
  if (manifest.inline.length) manifest.defaultDisplay = 'inline';
  await writeFile(path, JSON.stringify(manifest, null, 2));
  console.log(
    manifest.inline.length
      ? 'cards.json · 默认内联展示 ' + manifest.inline.length + ' 段，按 inline[].file 顺序嵌入对话'
      : 'cards.json · 请提供完整报告 index.html 和原始证据',
  );
  for (const { reviewId } of manifest.host) console.log('可选 MCP · reviewId ' + reviewId);
}

function inlinePage(page, html) {
  // 聊天内联视图使用同一播放器。片段在独立的宿主沙箱运行，使用实际容器宽度。
  const css =
    page
      .split('<style>')[1]
      .split('</style>')[0]
      .replace(':root {', '#calcite-inline-review {')
      .replace(/^(\s*)body\b/gm, '$1#calcite-inline-review') +
    '\n#calcite-inline-review{min-height:0;display:block;padding:0;background:transparent}';
  const body = html
    .split('<body>')[1]
    .split('</body>')[0]
    .replace('<script type="text/javascript">', '<script type="text/javascript">(()=>{')
    .replace(/<\/script>\s*$/, '})();</script>');
  return '<div id="calcite-inline-review" data-host="inline"><style>' + css + '</style>' + body + '</div>';
}

// 从请求位置之前的关键帧解码到片尾，避免用平均帧率推算变帧率视频的末帧时间。
function lastFrameTime(video, atMs) {
  const output = execFileSync('ffprobe', [
    '-v',
    'error',
    '-protocol_whitelist',
    'file',
    '-f',
    'mov',
    '-select_streams',
    'v:0',
    '-read_intervals',
    atMs / 1000 + '%',
    '-show_entries',
    'frame=best_effort_timestamp_time:format=start_time',
    '-of',
    'json',
    video,
  ]);
  const { frames, format } = JSON.parse(output);
  const last = Number(frames?.at(-1)?.best_effort_timestamp_time) - Number(format?.start_time ?? 0);
  valid(Number.isFinite(last) && last >= 0 && last * 1000 < atMs, '无法确认视频末帧时间');
  return Math.floor(last * 1000);
}

async function render(input, opts) {
  const recorded = (await stat(input)).isDirectory();
  const root = await realpath(recorded ? input : dirname(input));
  const run = await read(recorded ? join(input, 'run.json') : input);
  valid(!run.incomplete, '采集中断，不生成验收包');
  const notes = opts.notes ? await read(opts.notes) : {};
  const movie = recorded ? (run.evidence !== 'screenshots' ? 'raw.mp4' : null) : run.video;
  if (!recorded && movie) valid(!run.trials?.some((t) => t?.screenshots !== undefined), '请使用单一视频或分段截图，不可混用两种素材');
  const mode = opts.evidence ?? run.evidence ?? (movie ? (recorded ? 'both' : 'video') : 'screenshots');
  valid(['video', 'screenshots', 'both'].includes(mode), '不支持的证据类型');
  valid(movie || mode === 'screenshots', '独立截图没有原片，不能转为录像');
  const video = movie ? await source(root, movie) : null;
  const original = video ? videoInfo(video) : undefined;
  const duration = timeline(run, notes, original?.durationMs ?? 0, recorded);
  if (!recorded && !movie)
    valid(
      run.trials.every((t) => Array.isArray(t.screenshots) && t.screenshots.length),
      '每段需要至少一张本地截图',
    );
  run.durationMs = duration;
  run.output = mode;
  if (!recorded) delete run.video;
  if (run.trials.some((t) => t.history)) run.columns = ['ms', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'onGround'];
  delete run.reviewSHA256;
  delete run.rawSHA256;
  const out = resolve(opts.out);
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out);
  const files = [];
  const encode = (...args) =>
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-n', '-protocol_whitelist', 'file', '-f', 'mov', ...args], { cwd: out });
  if (video) {
    run.rawSHA256 = await digest(video);
    if (mode !== 'screenshots') {
      // 字幕和时间轴由页面绘制，保留视频分辨率，不重编码，也不复制音轨。
      encode(
        '-i',
        video,
        '-map',
        '0:v:0',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-c:v',
        'copy',
        '-movflags',
        '+faststart',
        'review.mp4',
      );
      const file = join(out, 'review.mp4');
      valid(Math.abs(videoInfo(file).durationMs - duration) <= 150, '成片时长发生偏移');
      run.reviewSHA256 = await digest(file);
      files.push('review.mp4');
    }
  }
  let lastFrameMs;
  for (const t of run.trials) {
    t.frames = [];
    if (mode === 'video') continue;
    let frames;
    if (video) {
      t.shotAtMs = t.startMs + (t.shotMs ?? Math.min(480, Math.floor((t.endMs - t.startMs) / 2)));
      frames = [
        ['before', Math.max(0, t.startMs - 80)],
        ['during', t.shotAtMs],
        ['after', Math.max(t.startMs, t.endMs - 60)],
      ];
    } else if (recorded) {
      valid(notes[t.id]?.shotMs === undefined, '原生截图时机只能在采集前指定');
      valid(['before,after', 'before,during,after'].includes(t.images?.map((im) => im.phase).join(',')), '截图序列不完整');
      frames = t.images.map((im) => [im.phase, im.requestedMs, t.id + '-' + im.phase + '.png']);
    } else {
      frames = t.screenshots.map((name, i) => [String(i + 1), t.startMs, name]);
      delete t.screenshots;
    }
    for (const [phase, atMs, name] of frames) {
      valid(time(atMs), '无效的截图时间');
      const ext = video ? '.png' : extname(name).toLowerCase();
      valid(['.png', '.jpg', '.jpeg', '.webp'].includes(ext), '仅接受 PNG、JPEG 或 WebP');
      const file = t.id + '-' + phase + ext;
      const dest = join(out, file);
      let capturedMs = atMs;
      if (video) {
        const extract = (ms) => encode('-ss', String(ms / 1000), '-i', video, '-map', '0:v:0', '-frames:v', '1', file);
        extract(atMs);
        // 请求时刻晚于最后一帧时，FFmpeg 会成功退出但不生成图片。
        if (!existsSync(dest)) {
          lastFrameMs ??= lastFrameTime(video, atMs);
          capturedMs = lastFrameMs;
          extract(capturedMs);
          if (phase === 'during') t.shotAtMs = capturedMs;
        }
      } else {
        const src = await source(root, name);
        const data = await readFile(src);
        valid(
          ext === '.png'
            ? data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
            : ext === '.webp'
              ? data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
              : data[0] === 255 && data[1] === 216,
          '截图内容与扩展名不符',
        );
        await writeFile(dest, data, { flag: 'wx' });
      }
      valid((await stat(dest)).size > 0, '截图失败');
      files.push(file);
      t.frames.push({
        file,
        phase,
        atMs: recorded || video ? capturedMs : undefined,
        requestedMs: capturedMs !== atMs ? atMs : undefined,
        sha256: await digest(dest),
      });
      run.durationMs = Math.max(run.durationMs, atMs);
    }
  }
  const webm = opts.card && run.reviewSHA256 ? await compatibilityVideo(out, original) : undefined;
  const media = await reportMedia(out, files, webm);
  if (webm) files.push(webm);
  // 只内嵌交互页面需要的字段，轨迹和原始回执留在 JSON 供详细复核。
  const view = {
    title: run.title,
    compact: !!run.reviewSHA256 && run.compact === true,
    summary: run.summary ?? run.subtitle,
    videoInfo: run.reviewSHA256 ? original : undefined,
    video: run.reviewSHA256 ? 'review.mp4' : null,
    webm: webm && (!media || media[webm]) ? webm : undefined,
    durationMs: run.durationMs,
    gaps: run.gaps,
    evidence: true,
    lowFps: run.trials.some((t) => t.gameFps?.status === 'low'),
    media,
    trials: run.trials.map(({ label, startMs, endMs, checks, verdict, note, detail, inputs, frames, fps, gameFps, metrics, cues }) => ({
      label,
      startMs,
      endMs,
      checks,
      verdict,
      note,
      detail,
      frames,
      inputs,
      cues,
      fps,
      gameFps,
      metrics,
    })),
  };
  const page = await readFile(template, 'utf8');
  await writeFile(join(out, 'index.html'), fillPage(page, view));
  await writeFile(join(out, 'evidence.json'), JSON.stringify(run, null, 2));
  if (opts.pack) await pack(out, [...files, 'index.html', 'evidence.json']);
  console.log(join(out, 'index.html'));
  if (opts.card) await card(page, view, out);
}

// 旧版记录的 .start 是进程启动时刻，保留偏移提示供人工核对。
async function importRun(opts) {
  const timestamp = (await readFile(opts.start, 'utf8')).trim();
  valid(/^\d+$/.test(timestamp), '录制起点需为 Unix 毫秒整数');
  const origin = Number(timestamp);
  const reset = Number(opts.resetMs);
  const rows = (await read(opts.trials)).trials;
  valid(time(origin) && time(reset) && Array.isArray(rows) && rows.length, '录制起点、复位时长或场景无效');
  const gaps = [],
    trials = [];
  for (const [i, r] of rows.entries()) {
    valid(/(Z|[+-]\d\d:\d\d)$/i.test(r.start), '场景时间必须含时区');
    const startMs = Date.parse(r.start) - origin;
    const endMs = startMs + r.history.at(-1)[0];
    const server = { evidence: r.server, pos: r.serverPos };
    if (['0', '1'].includes(String(r.flying))) server.flying = Boolean(Number(r.flying));
    if (r.accepted && !['-', '?'].includes(r.accepted)) server.action = r.accepted;
    if (reset && i && trials.at(-1).endMs < startMs)
      gaps.push({ label: '复位', startMs: Math.max(trials.at(-1).endMs, startMs - reset), endMs: startMs });
    trials.push({
      id: r.label,
      label: r.label,
      startMs,
      endMs,
      history: r.history,
      inputs: r.keys,
      inputMs: r.duration,
      fps: r.fps,
      mode: r.mode,
      server,
    });
  }
  const run = {
    title: opts.title,
    subtitle: opts.subtitle,
    startedAt: new Date(origin).toISOString(),
    timing: '录制进程启动时间与首帧可能有偏移',
    gaps,
    trials,
  };
  timeline(run, {}, videoInfo(resolve(opts.video)).durationMs, true);
  await mkdir(dirname(resolve(opts.out)), { recursive: true });
  await mkdir(opts.out);
  await copyFile(opts.video, join(opts.out, 'raw.mp4'));
  await writeFile(join(opts.out, 'run.json'), JSON.stringify(run, null, 2));
}

const cli = new Command('calcite visual');
cli
  .command('render <source>')
  .description('Render a run directory or local YAML / JSON timeline')
  .requiredOption('--out <directory>', 'new output directory')
  .option('--notes <file>', 'annotations by ID (YAML or JSON)')
  .option('--evidence <mode>', 'screenshots, video or both')
  .option('--card', 'prepare video cards for chat and MCP (screenshots produce a report only)')
  .option('--pack', 'include a ZIP with the report and selected evidence')
  .action(render);
cli
  .command('template')
  .option('--out <file>', 'offline HTML editor', 'review.html')
  .action(async ({ out }) => {
    valid(extname(out).toLowerCase() === '.html', '请使用 .html 文件名');
    await writeFile(out, await readFile(template), { flag: 'wx' });
    console.log(resolve(out));
  });
cli
  .command('import')
  .requiredOption('--video <file>')
  .requiredOption('--start <file>')
  .requiredOption('--trials <file>')
  .requiredOption('--title <title>')
  .requiredOption('--out <directory>')
  .option('--subtitle <text>')
  .option('--reset-ms <ms>', 'duration of confirmed resets', '0')
  .action(importRun);
cli.parseAsync().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
