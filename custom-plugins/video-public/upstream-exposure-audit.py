"""Upstream exposure audit: build the real upstream registry from the gateway's own channel
configuration and scan every surface a client or an ordinary user can read. Read-only.
Exit code 1 when any real upstream identifier (host, mapped upstream model name, boundary
name, upstream task id) appears on a client-facing surface. Official delivery links that the
product intentionally hands out are reported separately and never count as a leak."""
import importlib.util, json, re, sys, urllib.request
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp); sp.loader.exec_module(o)

def build_registry():
    hosts, upstream_models, public_names = set(), set(), set()
    for ch in o.read("select coalesce(json_agg(x),'[]') from (select base_url, model_mapping, setting from channels)x"):
        for u in re.findall(r'https?://([^/\s"]+)', (ch['base_url'] or '') + ' ' + (ch['setting'] or '')):
            hosts.add(u.lower().split(':')[0])
        try:
            for v in (json.loads(ch['model_mapping'] or '{}') or {}).values(): upstream_models.add(str(v).strip())
        except Exception: pass
    for r in o.read("select coalesce(json_agg(x),'[]') from (select model_name from models)x"): public_names.add(r['model_name'])
    for r in o.read("select coalesce(json_agg(x),'[]') from (select model from abilities)x"): public_names.add(r['model'])
    for r in o.read("select coalesce(json_agg(x),'[]') from (select distinct provider_model_key from channel_models where deleted_at is null)x", True): public_names.add(r['provider_model_key'])
    upstream_models = {m for m in upstream_models if m and len(m) >= 4 and m not in public_names}
    hosts = {h for h in hosts if h and h not in ('127.0.0.1', 'localhost')} | {'n16-safe-upstream', 'n15-safe-upstream'}
    return hosts, upstream_models

HOSTS, MODELS = build_registry()
BOUNDARY = r'(?<![A-Za-z0-9_.-])'
def true_hits(text):
    found = []
    for h in HOSTS:
        if re.search(BOUNDARY + re.escape(h) + r'(?![A-Za-z0-9.-])', text, re.I): found.append('host:' + h[:3] + '...')
    for m in MODELS:
        if re.search(BOUNDARY + re.escape(m) + BOUNDARY, text): found.append('model:' + m[:3] + '...')
    if re.search(r'\bmcp_[0-9a-f]{16,}', text): found.append('upstream-task-id')
    return found

# The product deliberately hands out the supplier-signed official delivery link on n16.
INTENTIONAL = ['tos-cn-beijing.volces.com', 'X-Tos-']
AMOUNT = re.compile(r'^[¥$€£]\s?\d[\d,]*(?:\.\d+)?$')
TPL = [re.compile(r'Not enough quota to pre-consume for this request:\s*(\S+)\s+remaining,\s*(\S+)\s+required\s*$'),
       re.compile(r'预扣费额度失败,\s*用户剩余额度:\s*([^,，]+?),\s*需要预扣费额度:\s*([^,，]+?)\s*$'),
       re.compile(r'預扣費額度失敗，使用者剩餘額度：([^，]+?)，需要預扣費額度：([^，]+?)\s*$'),
       re.compile(r'Insufficient user quota, remaining quota:\s*(\S+)\s*$'), re.compile(r'用户额度不足,\s*剩余额度:\s*([^,，]+?)\s*$'),
       re.compile(r'token quota is not enough, token remain quota:\s*([^,]+?),\s*need quota:\s*([^,]+?)\s*$')]
def user_projection(content):
    for rx in TPL:
        m = rx.search(content)
        if m and all(AMOUNT.match(g.strip()) for g in m.groups()): return 'Insufficient balance: ' + ' / '.join(g.strip() for g in m.groups())
    return 'Request failed'

def scan(name, records):
    hits, intentional = {}, 0
    for text in records:
        if not text: continue
        if any(k in text for k in INTENTIONAL): intentional += 1
        for h in true_hits(text): hits[h] = hits.get(h, 0) + 1
    return {'surface': name, 'records': len(records), 'true_hits': hits, 'records_with_intentional_official_link': intentional}

since = "extract(epoch from now())::bigint-7*86400"
client = [((r['rb'] or '') + ' ' + (r['e'] or '')) for r in o.read("select coalesce(json_agg(x),'[]') from (select left(response_body,4000) rb, left(error,400) e from api_call_logs where created_at > now() - interval '7 days' and (response_body is not null or error is not null))x", True)]
logs = o.read("select coalesce(json_agg(x),'[]') from (select content from logs where type=5 and created_at > " + since + ")x")
raw_logs = [(r['content'] or '') for r in logs]
user_logs = [user_projection(r['content'] or '') for r in logs]
catalog = [urllib.request.urlopen(urllib.request.Request('https://canvas.delvesoul.com/api/model-catalog', headers={'User-Agent': 'Mozilla/5.0'}), timeout=20).read().decode('utf-8', 'replace')]
pricing = [urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:12211/api/pricing', headers={'User-Agent': 'Mozilla/5.0'}), timeout=20).read().decode('utf-8', 'replace')]
results = [scan('client-facing responses and errors (canvas api_call_logs, 7d)', client),
           scan('user-visible error logs (7d)', user_logs),
           scan('admin-visible raw error logs (7d, diagnostic only)', raw_logs),
           scan('public canvas model catalog', catalog),
           scan('public pricing (/api/pricing)', pricing)]
leaks = {r['surface']: r['true_hits'] for r in results if r['true_hits'] and 'admin-visible' not in r['surface']}
out = {'registry': {'real_upstream_hosts': len(HOSTS), 'mapped_upstream_model_names': len(MODELS)}, 'surfaces': results, 'leaks': leaks, 'passed': not leaks}
print(json.dumps(out, ensure_ascii=False, indent=1))
sys.exit(1 if leaks else 0)
