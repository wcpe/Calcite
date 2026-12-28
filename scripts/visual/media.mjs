import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

async function dataUrl(path) {
  const ext = extname(path).slice(1).replace(/^jpg$/, 'jpeg');
  const type = ext === 'mp4' ? 'video/mp4' : 'image/' + ext;
  return 'data:' + type + ';base64,' + (await readFile(path, 'base64'));
}

// 单文件预览只内嵌已经过校验、写入报告目录的媒体。轨迹和服务端回执仍只保存在 evidence.json。
export async function reportMedia(dir, files) {
  let remaining = 64 * 1024 ** 2;
  for (const file of files) {
    remaining -= (await stat(join(dir, file))).size;
    if (remaining < 0) {
      console.warn('媒体超过 64 MiB，请保持报告目录完整，或使用 --card 生成回放预览。');
      return;
    }
  }
  const media = {};
  for (const file of files) media[file] = await dataUrl(join(dir, file));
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
async function previewVideo(dir, startMs, durationMs, bytes, original) {
  const { width, height, fps } = original;
  const rate = (bytes * 8000) / durationMs;
  const floor = Math.min(width, 720);
  if (durationMs > 5000 && rate < ((floor * floor * height) / width) * fps * 0.035) return;
  const work = await mkdtemp(join(dir, '.preview-'));
  try {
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
        file,
      ]);
      if ((await stat(file)).size > bytes) continue;
      const info = videoInfo(file);
      if (Math.abs(info.durationMs - durationMs) > Math.ceil(1000 / fps) + 1) throw Error('预览时间轴偏移超出一帧');
      return { video: await dataUrl(file), info };
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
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
    const cues = row.cues
      ?.filter((c) => includes(c.atMs))
      .map((c) => {
        const atMs = c.atMs - offset;
        return { ...c, atMs, ...(c.moveMs === undefined ? {} : { moveMs: Math.min(c.moveMs, atMs) }) };
      });
    trials.push({ ...row, startMs: start - from, endMs: end - from, checks, cues, verdict: end === row.endMs ? row.verdict : undefined });
  }
  return { ...source, durationMs: to - from, trials };
}

export async function* cardParts(dir, source, limit, media, original, from = 0, to = source.durationMs) {
  const whole = from === 0 && to === source.durationMs;
  const view = whole ? source : sliceTimeline(source, from, to);
  if (!whole) view.title += ' · ' + (from / 1000).toFixed(2) + '–' + (to / 1000).toFixed(2) + ' s';
  const result = await fitCard(dir, view, limit, media, original, from, whole);
  if (result) {
    yield { result, startMs: from, endMs: to };
    return;
  }
  if (!original || to - from < 1500 || !view.trials.length) throw Error('单个片段超过交付容量，请查看完整报告');
  const mid = (from + to) / 2;
  const bounds = view.trials.slice(1).map((t, i) => from + (view.trials[i].endMs + t.startMs) / 2);
  const cut = Math.round(bounds.length ? bounds.reduce((a, b) => (Math.abs(a - mid) < Math.abs(b - mid) ? a : b)) : mid);
  // 停留或复位间隙本身可能比操作更长。分段卡片只采纳有步骤覆盖的区间，完整报告始终保留全片。
  const start = from + view.trials[0].startMs,
    end = from + view.trials.at(-1).endMs;
  if (cut <= start || cut >= end) {
    yield* cardParts(dir, source, limit, media, original, start, end);
    return;
  }
  yield* cardParts(dir, source, limit, media, original, from, cut);
  yield* cardParts(dir, source, limit, media, original, cut, to);
}

// 为宿主和内联播放器分别计算预算。
async function fitCard(dir, source, limit, media, original, startMs, whole) {
  const result = structuredClone(source);
  const budget = Math.floor((limit - Buffer.byteLength(JSON.stringify(result).replaceAll('<', '\\u003c')) - 512) * 0.75);
  if (budget <= 0) return;
  if (source.video) {
    const path = join(dir, source.video);
    if (whole && (await stat(path)).size <= budget) {
      result.video = media?.[source.video] ?? (await dataUrl(path));
      result.videoInfo = original;
    } else {
      const preview = await previewVideo(dir, startMs, source.durationMs, budget, original);
      if (!preview) return;
      result.video = preview.video;
      result.videoInfo = preview.info;
      result.preview = true;
    }
  } else {
    const frames = [];
    for (const frame of result.trials.flatMap((t) => t.frames)) {
      const path = join(dir, frame.file);
      frames.push({ frame, path, bytes: (await stat(path)).size });
    }
    // 先计入小图，让未用完的额度留给大图。只对超过剩余均摊额度的图片转码。
    frames.sort((a, b) => a.bytes - b.bytes);
    let remaining = budget;
    for (const [i, { frame, path, bytes }] of frames.entries()) {
      if (bytes <= Math.floor(remaining / (frames.length - i))) {
        frame.file = media?.[frame.file] ?? (await dataUrl(path));
        remaining -= bytes;
      } else {
        // 原生截图模式不强制安装 FFmpeg。缺少编码器时由调用方保留可用的完整报告。
        const image = execFileSync('ffmpeg', [
          '-nostdin',
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-i',
          path,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(480,iw)':-2",
          '-q:v',
          '6',
          '-f',
          'image2pipe',
          '-c:v',
          'mjpeg',
          'pipe:1',
        ]);
        if (image.length > remaining) return;
        remaining -= image.length;
        frame.file = 'data:image/jpeg;base64,' + image.toString('base64');
        frame.name = frame.name.replace(/\.[^.]+$/, '.jpg');
        result.preview = true;
      }
    }
  }
  if (result.preview) result.summary = '压缩预览 · ' + (source.summary || '请用原始素材核对细节。');
  if (Buffer.byteLength(JSON.stringify(result)) <= limit) return result;
}
