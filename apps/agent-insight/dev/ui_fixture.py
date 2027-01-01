"""開發驗收用合成紀錄（不含任何真實內容）。用法：python dev/ui_fixture.py <projectsDir> <初始|追加>"""
import json, pathlib, sys
from datetime import datetime, timedelta, timezone

root = pathlib.Path(sys.argv[1]) / 'demo'
root.mkdir(parents=True, exist_ok=True)
now = datetime.now(timezone.utc)
ts = lambda s: (now + timedelta(seconds=s)).strftime('%Y-%m-%dT%H:%M:%S.000Z')

def turn(n, at, question, reply, thinking, result, path):
    base = dict(sessionId='demo-session', cwd='C:\\work\\demo-shop')
    return [
        dict(base, type='user', uuid=f'q{n}', timestamp=ts(at), message=dict(role='user', content=question)),
        dict(base, type='assistant', uuid=f'a{n}', timestamp=ts(at + 1), message=dict(id=f'm{n}', role='assistant', model='demo-model',
             usage=dict(input_tokens=1200, output_tokens=300),
             content=[dict(type='thinking', thinking=thinking), dict(type='text', text=reply),
                      dict(type='tool_use', id=f't{n}', name='Edit', input=dict(file_path=path, old_string='a', new_string='b'))])),
        dict(base, type='user', uuid=f'r{n}', timestamp=ts(at + 2), message=dict(role='user', content=[dict(type='tool_result', tool_use_id=f't{n}', content=result)])),
    ]

first = sys.argv[2] == '初始'
lines = turn(1, -3600, '（模擬）結帳頁的金額少算運費，請找出原因。', '（模擬）運費在折扣之後沒有加回，我改一下計算順序。', '（模擬）先看金額計算。', '（模擬）啟用前的結果', 'C:\\work\\demo-shop\\src\\cart.ts') if first else \
        turn(2, 0, '（模擬）再補一個測試。', '（模擬）已新增測試案例。', '（模擬）測試要涵蓋免運門檻。', '（模擬）password=DemoSecret123 ' + '很長的輸出 ' * 3000, 'C:\\work\\demo-shop\\tests\\cart.test.ts')
with open(root / 'demo-session.jsonl', 'a', encoding='utf-8') as f:
    for line in lines:
        f.write(json.dumps(line, ensure_ascii=False) + '\n')
