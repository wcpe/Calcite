#!/usr/bin/env python3
"""为验收原片附加按键、实测参数和服务端观测，按场景截帧，生成 JSON 与可选 ZIP。"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import unicodedata
import zipfile
import shutil

from report import report


def require(test, message):
    if not test:
        raise ValueError(message)


def finite(x):
    return type(x) in (float, int) and math.isfinite(x)


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def probe(path):
    raw = subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,duration', '-of', 'json', str(path)])
    stream = json.loads(raw)['streams'][0]
    return stream['width'], stream['height'], round(float(stream['duration'])*1000)


def stamp(ms):
    cs = round(ms/10)
    return f'{cs//360000}:{cs//6000%60:02}:{cs//100%60:02}.{cs%100:02}'


def caption(text, limit, size):
    # 仅允许可见文本，不解释外来 ASS 标签或转义序列。
    clean = ' '.join(str(text).split()).translate(str.maketrans({'{': '(', '}': ')', '\\': '/'}))
    units = [2 if unicodedata.east_asian_width(c) in 'WFA' else 1 for c in clean]
    budget = limit*size
    size = max(16, min(size, budget//max(sum(units), 1)))
    width = 0
    for i, char in enumerate(clean):
        width += units[i]
        if width*size > budget:
            print('字幕过长，建议缩短后重新出片：'+clean[:30], file=sys.stderr)
            return clean[:max(0, i-2)] + '…', size
    return clean, size


def key_summary(steps):
    """读取脚本预设，不执行旧 xdotool 字符串，也不把进程耗时当按住时长。"""
    if isinstance(steps, str):
        words = steps.split()
        if len(words) % 2:
            return '', ''
        steps = []
        for command, value in zip(words[::2], words[1::2]):
            if command == 'sleep' and re.fullmatch(r'\d+(?:\.\d+)?', value):
                steps.append(round(float(value)*1000))
            elif command in ('keydown', 'keyup'):
                steps.append(('+' if command == 'keydown' else '-')+value)
            else:
                return '', ''
    elapsed, held, names, intervals, first_down = 0, {}, [], [], {}
    for op in steps or []:
        if finite(op):
            elapsed += op
        elif isinstance(op, str) and re.fullmatch(r'[+-][A-Za-z0-9_]+', op):
            name = op[1:]
            if op[0] == '+' and name not in held:
                held[name] = elapsed
                first_down.setdefault(name, elapsed)
                names.append(name)
            elif op[0] == '-' and name in held:
                intervals.append((held.pop(name), elapsed))
            else:
                return '', ''
        else:
            return '', ''
    if held or not names:
        return '', ''
    aliases = {'space':'空格', 'Alt_L':'左 Alt', 'Alt_R':'右 Alt',
               'mouse1':'鼠标左键', 'mouse3':'鼠标右键'}
    keys = [aliases.get(k, k.upper() if len(k)==1 else k) for k in names]
    if len(keys) == 1:
        return keys[0], f'预设按住 {intervals[0][1]-intervals[0][0]} ms'
    if len(keys) == 2 and keys[0] == keys[1]:
        (a,b), (c,d) = intervals
        return '双击'+keys[0], f'预设按 {b-a} 隔 {c-b} 按 {d-c} ms'
    if 'Alt_L' in names and 'space' in names:
        delay = first_down['Alt_L']-first_down['space']
        return ' + '.join(keys), f'预设 Alt 相对空格 {delay:+} ms'
    return ' + '.join(keys), ''


def metric(trial):
    h = trial['history']
    require(len(h) >= 2 and all(len(row) >= 8 and all(finite(v) for v in row[:7])
                               and row[7] in (0, 1) for row in h), '轨迹需至少两点、包含时刻、坐标、速度及着地标志')
    require(h[0][0] >= 0 and all(a[0] <= b[0] for a, b in zip(h, h[1:])), '轨迹时钟倒退')
    require(h[-1][0] <= trial['endMs']-trial['startMs']+60, '轨迹超出场景时长')
    initial, final = h[0][1:4], h[-1][1:4]
    delta = [b-a for a, b in zip(initial, final)]
    distances = [math.hypot(r[1]-initial[0], r[3]-initial[2]) for r in h]
    server = trial.get('server') or {}
    parts = []
    if server.get('action'):
        action = server['action']
        parts.append({'dodge_back': '后闪已启动', 'dodge_forward': '前闪已启动',
                      'NoMatch': '无匹配规则'}.get(action, action))
    if 'flying' in server:
        require(type(server['flying']) is bool, 'flying 只能为 JSON 布尔值')
        parts.append('飞行中' if server['flying'] else '未飞行')
    error = None
    if 'pos' in server:
        pos = server['pos']
        require(len(pos) == 3 and all(finite(v) for v in pos), '服务端位置需要三个有限数值')
        error = math.dist(pos, final)
        parts.append(f'端服差 {error:.3f}')
    if not parts:
        parts.append('未核对服务端' if not server.get('evidence') else '详见回执')
    return dict(deltaXYZ=[round(v, 4) for v in delta], peakVertical=round(max(r[2] for r in h)-initial[1], 4),
                peakHorizontal=round(max(distances), 4),
                endHorizontal=round(distances[-1], 4), endPosError=error,
                maxSampleGapMs=max(b[0]-a[0] for a, b in zip(h, h[1:])),
                serverText='   '.join(parts))


HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 960
PlayResY: {height}
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Text,DejaVu Sans,22,&H00F6F6F6,&H00000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
"""


def prepare(run, notes, duration, height):
    trials = run['trials']
    ids = [t['id'] for t in trials]
    require(ids and len(set(ids)) == len(ids) and all(re.fullmatch(r'[A-Za-z0-9_-]{1,64}', i)
                                                     for i in ids), '场景 ID 必须唯一且仅含字母数字、下划线、短横线')
    require(not set(notes).difference(ids), '附注中有找不到的场景 ID')
    events = sorted([*trials, *run.get('gaps', [])], key=lambda t: t['startMs'])
    lines = [HEADER.format(height=height+116)]
    def add(start, end, x, y, msg, size, color, limit):
        msg, size = caption(msg, limit, size)
        style = f'{{\\pos({x},{height+y})\\fs{size}\\c&H{color}&}}'
        lines.append(f'Dialogue: 0,{stamp(start)},{stamp(end)},Text,,0,0,0,,{style}{msg}\n')
    add(0, duration, 22, 9, run['title'], 20, 'DBBE9A', 41)
    add(0, duration, 625, 9, run.get('subtitle', ''), 19, 'DBBE9A', 28)
    if events[0]['startMs'] > 0:
        add(0, events[0]['startMs'], 22, 49, '准备采集', 24, 'DDD2C6', 64)
    previous = 0
    for index, event in enumerate(events):
        a, b = event['startMs'], event['endMs']
        require(0 <= previous <= a < b <= duration, f'时间轴重叠或超过 {duration} ms 原片范围，检查时钟与起点')
        previous = b
        following = events[index+1]['startMs'] if index+1 < len(events) else duration
        end = following if following-b <= 1500 else b
        if end < following:
            add(end, following, 22, 49, '场景间隔 · 不计入位移', 24, 'DDD2C6', 64)
        if 'id' not in event:
            add(a, end, 22, 49, event['label'], 25, 'DDD2C6', 64)
            continue
        entry = notes.get(event['id'], {})
        require(set(entry) <= {'label', 'detail', 'note', 'verdict', 'shotMs', 'server'}, '附注字段不受支持')
        for k in entry:
            if k == 'server' and event.get('server'):
                require(not set(event['server']).intersection(entry[k]), '附注不能覆盖采集时的服务端回执')
                event[k].update(entry[k])
            else:
                event[k] = entry[k]
        stats = event['metrics'] = metric(event)
        if run.get('metadata', {}).get('local') and not event.get('server'):
            stats['serverText'] = '单人世界 · 客户端观测'
        if event.get('verdict'):
            colors = {'通过':'C1EE89', '失败':'8888FF', '未复现':'F1D6B5', '证据不足':'83CCFF'}
            require(event['verdict'] in colors, '结论应为通过、失败、未复现或证据不足')
            add(a, end, 490, 9, event['verdict'], 21, colors[event['verdict']], 10)
        offset = event.get('shotMs', min(480, (b-a)//2))
        require(finite(offset) and 0 <= offset < b-a, '截图时间须在本段内')
        event['shotAtMs'] = a+offset
        fps = event.get('fps')
        keys, preset = key_summary(event.get('inputs'))
        if keys and event['label'] == event['id']:
            event['label'] = keys
        param = event.get('detail') or preset
        if not param and event.get('inputMs') is not None:
            param = f"输入流程共 {event['inputMs']} ms"
        event['displayDetail'] = param
        if fps is not None:
            param += f'    开始时 {fps} FPS'
        add(a, end, 22, 38, event['label'], 26, 'FFF3E5', 33)
        add(a, end, 22, 79, param, 19, 'DBBE9A', 40)
        x, y, z = stats['deltaXYZ']
        add(a, end, 490, 40, f'本段位移    X {x:+.2f}   Y {y:+.2f}   Z {z:+.2f}', 21, 'C1EE89', 40)
        observed = stats['serverText']
        if stats['peakVertical'] > 0.01:
            observed = f"上升峰值 {stats['peakVertical']:.2f}    {observed}"
        add(a, end, 490, 79, observed, 19, 'F1D6B5', 40)
    return ''.join(lines)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('run', type=Path, help='含 run.json 和截图或原片的目录')
    p.add_argument('--notes', type=Path, help='按场景 ID 补充说明、采样截图时间和服务器读数')
    p.add_argument('--out', type=Path, required=True, help='新建目录，拒绝覆盖')
    p.add_argument('--evidence', choices=['video','screenshots','both'], help='缺省沿用采集设置')
    p.add_argument('--pack', action='store_true', help='确认画面及数据可分享后，另生成 ZIP')
    args = p.parse_args()
    run = json.loads((args.run/'run.json').read_text())
    require(not run.get('incomplete'), '采集中断，保留现场排查，不生成验收包')
    notes = json.loads(args.notes.read_text()) if args.notes else {}
    direct = run.get('evidence') == 'screenshots'
    mode = args.evidence or run.get('evidence', 'both')
    require(mode in ('video','screenshots','both'), '不支持的证据类型')
    require(not direct or mode == 'screenshots', '独立截图没有连续原片，不能转为录像')
    video = (args.run/'raw.mp4').resolve()
    if direct:
        duration = max(t['endMs'] for t in run['trials'] + run.get('gaps', []))
        height = 540
        require(not any('shotMs' in n for n in notes.values()), '直接截图的时机只能在采集前指定')
    else:
        w, h, duration = probe(video)
        height = 2*round(h*480/w)
        run['rawSHA256'] = digest(video)
    ass = prepare(run, notes, duration, height)
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    files = []
    run.pop('reviewSHA256', None)

    def encode(*opts):
        subprocess.run(['ffmpeg','-nostdin','-v','error','-n', *opts], cwd=out, check=True)

    if mode != 'screenshots':
        (out/'overlay.ass').write_text(ass)
        encode('-i', str(video), '-map','0:v:0', '-map_metadata','-1','-an',
               '-vf', f'scale=960:{height},setsar=1,pad=960:{height+116}:0:0:color=0x101D2B,ass=overlay.ass',
               '-c:v','libx264','-threads','4','-crf','18','-preset','veryfast',
               '-pix_fmt','yuv420p','-movflags','+faststart','review.mp4')
        require(abs(probe(out/'review.mp4')[2]-duration) <= 150, '成片时长发生偏移')
        run['reviewSHA256'] = digest(out/'review.mp4')
        files.append('review.mp4')

    for t in run['trials']:
        t['frames'] = []
        if mode != 'video':
            if direct:
                t.pop('shotAtMs', None)
                wanted = [(im['phase'], im['requestedMs']) for im in t['images']]
                require([phase for phase,_ in wanted] in (['before','after'], ['before','during','after']),
                        '截图序列不完整')
            else:
                wanted = [('before',max(0,t['startMs']-80)), ('during',t['shotAtMs']), ('after',t['endMs']-60)]
            for phase, at in wanted:
                image = t['id']+'-'+phase+'.png'
                require(finite(at) and at >= 0, '截图时间无效')
                if direct:
                    src = args.run/image
                    require(src.is_file() and not src.is_symlink(), '缺失截图或来源不合法 '+image)
                    with src.open('rb') as f:
                        require(f.read(8) == b'\x89PNG\r\n\x1a\n', '不是 PNG 截图')
                    shutil.copyfile(src, out/image)
                    duration = max(duration, at)
                else:
                    encode('-ss', str(at/1000), '-i',str(video),'-map','0:v:0','-frames:v','1',image)
                require((out/image).stat().st_size > 0, '截图失败')
                files.append(image)
                t['frames'].append(dict(file=image, phase=phase, atMs=at, sha256=digest(out/image)))
        print(t['id'], t['metrics']['deltaXYZ'], t['metrics']['serverText'])
    run.update(durationMs=duration, output=mode, columns=['ms','x','y','z','vx','vy','vz','onGround'])
    (out/'evidence.json').write_text(json.dumps(run, ensure_ascii=False, indent=2, allow_nan=False))
    (out/'index.html').write_text(report(run))
    files.extend(['index.html','evidence.json'])
    if args.pack:
        with zipfile.ZipFile(out/'evidence.zip','x') as z:
            for item in files:
                z.write(out/item, item)
        with zipfile.ZipFile(out/'evidence.zip') as z:
            require(z.testzip() is None, '证据包校验失败')


if __name__ == '__main__':
    main()
