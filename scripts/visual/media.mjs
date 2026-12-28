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

// 压缩只用于展示。保留完整时间轴，让检查点仍然指向原来的时间。
async function previewVideo(dir, durationMs, bytes) {
  const rate = Math.floor((bytes * 8 * 0.85 * 1000) / durationMs);
  if (rate < 16000) return;
  const work = await mkdtemp(join(dir, '.preview-'));
  try {
    const file = join(work, 'preview.mp4');
    execFileSync('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-n',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-i',
      join(dir, 'review.mp4'),
      '-map',
      '0:v:0',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-an',
      '-vf',
      "fps=10:round=up,scale='min(512,trunc(iw/2)*2)':-2",
      '-threads',
      '2',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-b:v',
      String(rate),
      '-maxrate',
      String(rate),
      '-bufsize',
      String(rate * 2),
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      file,
    ]);
    if ((await stat(file)).size <= bytes) return dataUrl(file);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// 为宿主和内联播放器分别计算预算。媒体过大时先保留时间轴和全部结论。
export async function fitCard(dir, source, limit, media) {
  const result = structuredClone(source);
  const budget = Math.floor((limit - Buffer.byteLength(JSON.stringify(result)) - 256) * 0.75);
  if (budget <= 0) return;
  if (source.video) {
    const path = join(dir, source.video);
    if ((await stat(path)).size <= budget) result.video = media?.[source.video] ?? (await dataUrl(path));
    else {
      result.video = await previewVideo(dir, source.durationMs, budget);
      if (!result.video) return;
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
