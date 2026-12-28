"""生成离线、无需脚本的可视化验收页。只引用证据目录内的图片和视频。"""
from html import escape


def text(value):
    return escape(str(value), quote=True)


def report(run):
    cards = []
    for index, row in enumerate(run['trials'], 1):
        stats = row['metrics']
        x, y, z = stats['deltaXYZ']
        verdict = row.get('verdict') or '待核对'
        figures = []
        for image in row.get('frames', []):
            filename = text(image['file'])
            phase = {'before': '操作前', 'during': '动作中', 'after': '观察结束'}[image['phase']]
            figures.append(f'<figure><a href="{filename}"><img loading="lazy" src="{filename}" alt="{phase}"></a>'
                           f'<figcaption>{phase} · {image["atMs"] / 1000:.2f} s</figcaption></figure>')
        tag = {'通过': 'ok', '失败': 'bad'}.get(verdict, '')
        fps = f' · {row["fps"]} FPS' if row.get('fps') is not None else ''
        start, end = row['startMs']/1000, row['endMs']/1000
        play = f'<a href="review.mp4#t={start:.3f},{end:.3f}">播放本段</a>' if run.get('reviewSHA256') else ''
        screens = ' → '.join(text(name or '游戏画面') for _, name in row.get('screens', []))
        peak = f'　上升峰值 +{stats["peakVertical"]:.2f}' if stats["peakVertical"] > 0.01 else ''
        cards.append(f'''<section id="case-{index}">
        <header><small>{index:02d} / {row["startMs"]/1000:.2f} s</small><h2>{text(row["label"])}</h2>
        <strong class="{tag}">{text(verdict)}</strong></header>
        <p>{text(row["displayDetail"])}{text(fps)} · {end-start:.2f} 秒　{play}</p>
        <p>{screens}</p>
        <div class="frames">{''.join(figures)}</div>
        <footer><b>位移（格）</b> X {x:+.2f}　Y {y:+.2f}　Z {z:+.2f}{peak}
        <span>{text(stats["serverText"])}</span></footer>
        <p>{text(row.get("note",""))}</p></section>''')
    video = '<video controls preload="metadata" src="review.mp4"></video>' if run.get('reviewSHA256') else ''
    nav = ''.join(f'<a href="#case-{i}">{i:02d} {text(row["label"])}</a>' for i,row in enumerate(run['trials'],1))
    meta = run.get('metadata', {})
    details = ' · '.join(text(v) for v in (meta.get('target'), meta.get('version'), meta.get('loader'), meta.get('resourcePack')) if v)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>{text(run['title'])}</title>
    <style>
    *{{box-sizing:border-box}}body{{background:#eef2f6;color:#152838;font:16px/1.6 system-ui,sans-serif;margin:0}}
    main{{max-width:1180px;margin:auto;padding:clamp(14px,3vw,36px)}}h1,h2,p,figure{{margin:0}}
    h1{{font-size:clamp(24px,4vw,38px)}}h2{{font-size:21px;flex:1;min-width:160px}}
    header,footer{{display:flex;align-items:center;gap:16px;flex-wrap:wrap}}
    footer{{border-top:1px solid #e5eaf0;padding-top:12px;font-variant-numeric:tabular-nums}}
    section{{background:white;border:1px solid #d8e2eb;border-radius:14px;padding:20px;margin-top:20px}}
    small,figcaption,p{{color:#4b6275}}p:not(:empty){{margin:6px 0}}small{{font-weight:600}}
    .frames{{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,265px),1fr));gap:12px;margin:16px 0}}
    img,video{{border-radius:7px;display:block;width:100%;background:#142938}}video{{margin:18px auto;max-height:72vh}}
    strong{{color:#986012}}.ok{{color:#126645}}.bad{{color:#ad3041}}footer span{{margin-left:auto}}
    a{{color:#14654c}}figcaption{{padding-top:5px;font-size:14px}}main>small{{letter-spacing:2px}}
    nav{{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:15px;margin-top:16px}}section{{scroll-margin-top:12px}}
    </style></head><body><main><small>CALCITE / 可视化验收</small><h1>{text(run['title'])}</h1>
    <p>{text(run.get('subtitle',''))} · {len(cards)} 个场景 · <a href="evidence.json">轨迹与回执</a></p>
    <p>{details}</p><nav>{nav}</nav>{video}{''.join(cards)}</main></body></html>'''
