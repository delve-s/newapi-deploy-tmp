"""Zero-cost production probe for the canvas envelope: invalid durations are rejected by the plugin
before any paid submission, so the error text proves which contract parsed the body. No key is printed."""
import importlib.util, json, pathlib, urllib.request, urllib.error
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp); sp.loader.exec_module(o)
BASE = 'http://127.0.0.1:12211'
key = o.read("select to_json(key) from tokens where user_id=2 and name='my' and status=1")
H = {'Authorization': 'Bearer sk-'+key, 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/json'}
PRIVATE = ['seedance2.0-A', 'seedance2.0-fast-A', 'seedance2.0-mini-A', 'seedance2.5-A', 'seedance2.5-flash-A', 'sd_2.0_mini_discount', 'sd_2.0_fast_discount', 'sd_2.0_discount', 'sd_2.5_discount_v1', 'n16-safe-upstream']
def tasks(): return o.read('select to_json(count(*)) from tasks')
def post(body):
    req = urllib.request.Request(BASE+'/v1/videos', data=json.dumps(body).encode(), headers=H)
    try: r = urllib.request.urlopen(req, timeout=25)
    except urllib.error.HTTPError as ex: r = ex
    with r: return r.status, r.read().decode('utf-8', 'replace')
def envelope(model, prompt, **params): return {'model': model, 'input': {'prompt': prompt}, 'parameters': params}
before = tasks(); results = []
cases = [
    ('Seedance2.0-N17', envelope('Seedance2.0-N17', 'a walking cat', resolution='720P', ratio='16:9', duration=99), 'duration'),
    ('Seedance2.0-mini-N17', envelope('Seedance2.0-mini-N17', 'a walking cat', duration=99), 'duration'),
    ('Seedance2.0-N16', envelope('Seedance2.0-N16', 'A quiet scene', resolution='720P', ratio='16:9', duration=99), '时长'),
    ('Seedance2.5-N16', envelope('Seedance2.5-N16', 'A quiet scene', duration=99), '时长'),
    ('Seedance2.0-N16 watermark', envelope('Seedance2.0-N16', 'A quiet scene', duration=5, watermark=True), '水印'),
]
for label, body, needle in cases:
    status, text = post(body)
    for bad in PRIVATE: assert bad not in text, 'supplier information exposed'
    ok = status == 400 and needle in text and 'nonempty prompt' not in text and '不支持的生成参数' not in text
    results.append({'case': label, 'status': status, 'proved_envelope_path': ok, 'error': text[:160]})
    assert ok, (label, status, text[:300])
after = tasks(); assert after == before, ('a rejected probe created a task', before, after)
out = {'passed': True, 'tasks_created': after-before, 'real_generation_calls': 0, 'results': results}
pathlib.Path(__file__).with_name('probe-result.json').write_text(json.dumps(out, ensure_ascii=False, indent=2))
print(json.dumps(out, ensure_ascii=False))
