#!/usr/bin/env python3
"""把已有的 Calcite .start、原片和 trials JSON 转为可复核的录像目录。"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('video', 'start', 'trials', 'out'):
        parser.add_argument('--' + key, type=Path, required=True)
    parser.add_argument('--title', required=True)
    parser.add_argument('--subtitle', default='')
    parser.add_argument('--reset-ms', type=int, default=0, help='仅在确定每段之间均有人工复位时标注末尾的毫秒数')
    args = parser.parse_args()
    origin = int(args.start.read_text().strip())
    data = json.loads(args.trials.read_text())
    rows = data['trials']
    if not rows or args.reset_ms < 0:
        parser.error('缺少场景或复位时长无效')
    trials, gaps = [], []
    for row in rows:
        t = datetime.fromisoformat(row['start'].replace('Z', '+00:00'))
        if t.tzinfo is None:
            parser.error('场景时间必须含时区')
        begin = round(t.timestamp() * 1000) - origin
        history = row['history']
        server = {}
        if row.get('serverPos') is not None:
            server['pos'] = row['serverPos']
        if str(row.get('flying')) in ('0', '1'):
            server['flying'] = int(row['flying']) == 1
        if row.get('accepted') not in (None, '-', '?'):
            server['action'] = row['accepted']
        if row.get('server'):
            server['evidence'] = row['server']
        if args.reset_ms and trials:
            last = trials[-1]['endMs']
            if begin > last:
                gaps.append(dict(startMs=max(last, begin-args.reset_ms), endMs=begin, label='测试复位 · 返回起点'))
        trials.append(dict(id=row['label'], label=row['label'], startMs=begin,
                           endMs=begin+history[-1][0], history=history, fps=row.get('fps'),
                           inputs=row.get('keys', ''), inputMs=row.get('duration'),
                           mode=row.get('mode'), server=server))
    run = dict(title=args.title, subtitle=args.subtitle, trials=trials, gaps=gaps,
               startedAt=datetime.fromtimestamp(origin/1000, timezone.utc).isoformat(),
               timing='原始 .start 为录制进程启动时间，首帧可能有偏移')
    args.out.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(args.video, args.out/'raw.mp4')
    (args.out/'run.json').write_text(json.dumps(run, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
