import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

async function dataUrl(path) {
  const ext = extname(path).slice(1).replace(/^jpg$/, 'jpeg');
  const type = ext === 'mp4' || ext === 'webm' ? 'video/' + ext : 'image/' + ext;
  return 'data:' + type + ';base64,' + (await readFile(path, 'base64'));
}

// 无 VP9 编码器时沿用 MP4 的完整预算，不为了缺失的兼容格式额外拆卡。
function supportsWebm() {
  try {
    return /\blibvpx-vp9\b/.test(execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', stdio: 'pipe' }));
  } catch {
    return false;
  }
}

// 卡片以已经裁好的 MP4 为输入，确保两种编码具有相同的时间原点、画幅与帧序列。
async function encodeWebm(input, webm, info, bytes, preview) {
  try {
    execFileSync(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-n',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-threads',
        '2',
        '-i',
        input,
        '-map',
        '0:v:0',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-an',
        '-filter_threads',
        '2',
        '-fps_mode',
        'passthrough',
        '-c:v',
        'libvpx-vp9',
        '-threads',
        '3',
        '-row-mt',
        '1',
        '-deadline',
        preview ? 'realtime' : 'good',
        '-cpu-used',
        preview ? '5' : '4',
        '-crf',
        preview ? '35' : '31',
        '-b:v',
        '0',
        '-pix_fmt',
        'yuv420p',
        '-fs',
        String(bytes + 1),
        webm,
      ],
      { stdio: 'pipe', timeout: 60000 },
    );
    // -fs 达到上限时 ffmpeg 也可能返回成功，截短的副本不能与原有检查点共用。
    if ((await stat(webm)).size > bytes) return 'oversize';
    const duration = Number(
      execFileSync('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration', '-of', 'csv=p=0', webm], {
        encoding: 'utf8',
      }),
    );
    return Number.isFinite(duration) && Math.abs(duration * 1000 - info.durationMs) <= 2 ? 'ok' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

// 独立报告只为短片保留整段兼容副本。长片的兼容视频随各自的卡片生成。
export async function compatibilityVideo(dir, original) {
  if (!original || original.durationMs > 60000) return;
  const work = await mkdtemp(join(dir, '.compat-'));
  try {
    const webm = join(work, 'review.webm');
    if ((await encodeWebm(join(dir, 'review.mp4'), webm, original, 8388608, false)) !== 'ok') return;
    await rename(webm, join(dir, 'review.webm'));
    return 'review.webm';
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// 单文件预览只内嵌已经过校验、写入报告目录的媒体。轨迹和服务端回执仍只保存在 evidence.json。
export async function reportMedia(dir, files, optional) {
  let remaining = 64 * 1024 ** 2;
  for (const file of files) {
    remaining -= (await stat(join(dir, file))).size;
    if (remaining < 0) {
      console.warn('媒体超过 64 MiB，请保持报告目录完整。');
      return;
    }
  }
  const media = {};
  for (const file of files) media[file] = await dataUrl(join(dir, file));
  // 兼容副本不能挤掉原本可离线打开的原片与截图。
  if (optional && (await stat(join(dir, optional))).size <= remaining) media[optional] = await dataUrl(join(dir, optional));
  return media;
}

export function videoInfo(path) {
  const output = execFileSync('ffprobe', [
    '-v',
    'error',
    '-protocol_whitelist',
    'file',
    '-f',
    'mov',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=duration,width,height,avg_frame_rate',
    '-of',
    'json',
    path,
  ]);
  const stream = JSON.parse(output).streams[0];
  const [n, d] = (stream?.avg_frame_rate ?? '').split('/').map(Number);
  const durationMs = Math.round(1000 * Number(stream?.duration));
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || !stream.width || !stream.height || !(n / d > 0 && Number.isFinite(n / d)))
    throw Error('没有读到有效的视频时长或帧率');
  return { durationMs, width: stream.width, height: stream.height, fps: Math.round((n / d) * 1000) / 1000 };
}

// 保持源时间戳和帧率。用实际编码大小决定是否分段，不把任意长度的动作挤进固定码率。
async function previewVideo(dir, work, startMs, durationMs, bytes, original) {
  const { width, height, fps } = original;
  const rate = (bytes * 8000) / durationMs;
  const floor = Math.min(width, 720);
  if (durationMs > 5000 && rate < ((floor * floor * height) / width) * fps * 0.035) return;
  const adaptive = Math.max(floor, Math.floor(Math.sqrt((rate * width) / height / fps / 0.07)));
  for (const [index, [maxWidth, crf]] of [
    [1280, 19],
    [Math.min(1080, adaptive), 22],
    [floor, 24],
  ].entries()) {
    const file = join(work, index + '.mp4');
    const w = Math.floor(Math.min(width, maxWidth) / 2) * 2;
    execFileSync('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-n',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-threads',
      '2',
      '-ss',
      String(startMs / 1000),
      '-i',
      join(dir, 'review.mp4'),
      '-t',
      String(durationMs / 1000),
      '-map',
      '0:v:0',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-an',
      '-filter_threads',
      '2',
      '-vf',
      'scale=' + w + ':-2:flags=lanczos',
      '-fps_mode',
      'passthrough',
      '-threads',
      '2',
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-fs',
      String(bytes + 1),
      file,
    ]);
    if ((await stat(file)).size > bytes) continue;
    const info = videoInfo(file);
    if (Math.abs(info.durationMs - durationMs) > Math.ceil(1000 / fps) + 1) throw Error('预览时间轴偏移超出一帧');
    return { file, info };
  }
}

// 分卡切入实测的匀速移动时，补齐边界坐标，不复制点击、焦点或文字。
function sliceCues(cues, from, to) {
  if (!cues) return;
  const result = cues
    .filter((c) => c.atMs >= from && c.atMs < to)
    .map((c) => {
      const atMs = c.atMs - from;
      return { ...c, atMs, ...(c.moveMs === undefined ? {} : { moveMs: Math.min(c.moveMs, atMs) }) };
    });
  let prev;
  for (const next of cues) {
    if (next.x == null) continue;
    if (prev && next.moveMs && next.atMs > from && prev.atMs < to) {
      const start = Math.max(prev.atMs, next.atMs - next.moveMs);
      const position = (ms) => {
        const u = Math.max(0, ms - start) / (next.atMs - start);
        return { atMs: ms - from, x: prev.x + (next.x - prev.x) * u, y: prev.y + (next.y - prev.y) * u };
      };
      if (prev.atMs < from) result.unshift(position(from));
      if (next.atMs >= to && start < to - 1) result.push({ ...position(to - 1), moveMs: to - 1 - Math.max(start, from) });
    }
    prev = next;
  }
  return result;
}

// 检查点和指针的时刻都相对步骤起点。只在单个步骤本身超限时才切开该步骤。
export function sliceTimeline(source, from, to) {
  const trials = [];
  for (const row of source.trials) {
    const start = Math.max(from, row.startMs),
      end = Math.min(to, row.endMs);
    if (start >= end) continue;
    const offset = start - row.startMs;
    const includes = (at) => at >= offset && at < end - row.startMs;
    const checks = row.checks
      .filter((c) => includes(c.atMs ?? row.endMs - row.startMs - 1))
      .map((c) => (c.atMs === undefined ? c : { ...c, atMs: c.atMs - offset }));
    const cues = sliceCues(row.cues, offset, end - row.startMs);
    const part = { ...row, startMs: start - from, endMs: end - from, checks, cues, verdict: end === row.endMs ? row.verdict : undefined };
    // 没有显式检查项的步骤只在最后一段计入结论，其余空片段仅供回放。
    if (!checks.length && (row.checks.length || end < row.endMs)) part.playbackOnly = true;
    trials.push(part);
  }
  return { ...source, durationMs: to - from, trials };
}

export async function* cardParts(dir, source, limit, media, original, from = 0, to = source.durationMs, vp9 = supportsWebm()) {
  if (!source.video || !original) throw Error('视频卡片需要原片');
  const whole = from === 0 && to === source.durationMs;
  const view = whole ? source : sliceTimeline(source, from, to);
  if (!whole) view.title += ' · ' + (from / 1000).toFixed(2) + '–' + (to / 1000).toFixed(2) + ' s';
  const result = await fitCard(dir, view, limit, media, original, from, whole, vp9);
  if (result) {
    yield { result, startMs: from, endMs: to };
    return;
  }
  if (to - from < 1500 || !view.trials.length) throw Error('单个片段超过交付容量，请查看完整报告');
  const mid = (from + to) / 2;
  const bounds = view.trials.slice(1).map((t, i) => from + (view.trials[i].endMs + t.startMs) / 2);
  const cut = Math.round(bounds.length ? bounds.reduce((a, b) => (Math.abs(a - mid) < Math.abs(b - mid) ? a : b)) : mid);
  // 停留或复位间隙本身可能比操作更长。分段卡片只采纳有步骤覆盖的区间，完整报告始终保留全片。
  const start = from + view.trials[0].startMs,
    end = from + view.trials.at(-1).endMs;
  if (cut <= start || cut >= end) {
    yield* cardParts(dir, source, limit, media, original, start, end, vp9);
    return;
  }
  yield* cardParts(dir, source, limit, media, original, from, cut, vp9);
  yield* cardParts(dir, source, limit, media, original, cut, to, vp9);
}

// 分段采用相同的内联和宿主预算规则。先尝试复用报告媒体，必要时为 VP9 留出空间。
async function fitCard(dir, source, limit, media, original, startMs, whole, vp9) {
  const result = { ...source };
  const size = () => Buffer.byteLength(JSON.stringify(result).replaceAll('<', '\\u003c'));
  const budget = Math.floor((limit - size() - 512) * 0.75);
  if (budget <= 0) return;
  const canSplit = source.durationMs >= 1500 && source.trials.length;
  if (vp9 && canSplit && source.durationMs > 60000) return;
  const input = join(dir, source.video);
  const rawBytes = whole ? (await stat(input)).size : Infinity;
  const fullWebm = whole && media?.['review.webm'];
  const originalFits = rawBytes <= budget && fullWebm && rawBytes + fullWebm.length * 0.75 <= budget;
  const mp4Budget = vp9 && canSplit && !originalFits ? Math.floor(budget * 0.6) : budget;
  const work = await mkdtemp(join(dir, '.preview-'));
  try {
    let file = input;
    if (rawBytes <= mp4Budget) {
      result.video = media?.[source.video] ?? (await dataUrl(input));
      result.videoInfo = original;
    } else {
      const preview = await previewVideo(dir, work, startMs, source.durationMs, mp4Budget, original);
      if (!preview) return;
      file = preview.file;
      result.video = await dataUrl(file);
      result.videoInfo = preview.info;
      result.preview = true;
      result.summary = '压缩预览 · ' + (source.summary || '请用原始素材核对细节。');
    }
    const remaining = limit - size();
    if (remaining < 0) return;
    if (originalFits) {
      result.webm = fullWebm;
    } else if (vp9) {
      // 分片的真实时长可能与整数毫秒切点相差一帧，校验以该片的 MP4 为准。
      const path = join(work, 'part.webm');
      const bytes = Math.floor((remaining - 48) * 0.75);
      const status = bytes > 0 ? await encodeWebm(file, path, result.videoInfo, bytes, true) : 'oversize';
      if (status === 'ok') result.webm = await dataUrl(path);
      if (status === 'oversize' && canSplit) return;
    }
    if (result.webm && size() > limit) delete result.webm;
    return result;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
