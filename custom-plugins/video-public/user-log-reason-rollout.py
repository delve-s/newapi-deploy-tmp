"""Release: ordinary users see their own gateway quota refusal (balance or token quota) in
their error logs instead of a bare "Request failed"; everything upstream stays hidden.
smoke <image>: pull if missing; boot the image on a copy of the isolated fixture; verify the
  version, the bundle strings and the exact user-facing behaviour through /api/log/self; destroy.
activate <image>: switch compose + start.sh; verify version, bundle, unchanged configuration,
  untouched sibling containers and denied anonymous task listing."""
import datetime, fcntl, hashlib, importlib.util, json, os, pathlib, re, secrets, shutil, sqlite3, subprocess, sys, time, urllib.request, urllib.error
from http.cookiejar import CookieJar
os.umask(0o077)
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp); sp.loader.exec_module(o)
P = pathlib.Path(__file__).parent
COMPOSE = pathlib.Path('/opt/proxy/docker-compose.yml')
OLD_IMAGE = 'ghcr.io/delve-s/new-api:v1.0.0-rc.52-private-dde4670ddc24-34.1'
NEW_SHA = '303330300fca'
IMAGE_RE = re.compile(r'ghcr\.io/delve-s/new-api:v1\.0\.0-rc\.52-private-' + NEW_SHA + r'-\d+\.\d+')
FIXTURE = pathlib.Path('/opt/proxy/newapi/ops-backups/n15-assets-20261114T021558Z/isolated')
QUOTA_CONTENT = 'status_code=403, Not enough quota to pre-consume for this request: ¥0.221178 remaining, ¥0.572000 required'
UPSTREAM_CONTENT = 'status_code=500, dial tcp 10.0.0.1:443: connect: connection refused; see https://supplier.example/debug'
BUNDLE_STRINGS = ['余额不足', '令牌额度不足', 'Insufficient balance']

def run(args, timeout=120, **kw):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, **kw)

def http(url, timeout=20, data=None, headers=None):
    h = {'User-Agent': 'Mozilla/5.0'}
    h.update(headers or {})
    req = urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return r.status, r.read()
    except urllib.error.HTTPError as e: return e.code, e.read()
    except Exception: return 0, b''

def pricing():
    status, body = http('http://127.0.0.1:12211/api/pricing'); assert status == 200, status
    data = json.loads(body)['data']
    # List fields (enable_groups, supported_endpoint_types, billing examples) come out of map
    # iteration in a different order whenever the pricing cache is rebuilt, so compare canonically.
    def canon(row):
        row = dict(row)
        for key, value in row.items():
            if isinstance(value, list):
                row[key] = sorted(value, key=lambda x: json.dumps(x, sort_keys=True, ensure_ascii=False))
        return row
    return {r['model_name']: hashlib.sha256(json.dumps(canon(r), sort_keys=True, ensure_ascii=False).encode()).hexdigest() for r in data}

def snapshot():
    return {'channels': o.read('select count(*) from channels'), 'abilities': o.read('select count(*) from abilities'), 'models': o.read('select count(*) from models'),
            'options': o.read('select count(*) from options'), 'plugins': o.read('select count(*) from task_plugins where active'), 'pricing': pricing()}

def containers():
    out = {}
    for n in ['postgres', 'redis', 'mycanvas-backend-1', 'mycanvas-web-1', 'mycanvas-postgres-1', 'mycanvas-redis-1', 'mycanvas-yingce-agent-1', 'n15-safe-upstream', 'n16-safe-upstream']:
        r = run(['docker', 'inspect', n, '--format', '{{.State.StartedAt}}']); out[n] = r.stdout.strip() if r.returncode == 0 else 'missing'
    return out

def bundle_of(base):
    status, body = http(base + '/'); assert status == 200 and b'static/js/index.' in body, status
    bundle = re.search(rb'static/js/index\.[a-z0-9]+\.js', body).group(0).decode()
    status, js = http(base + '/' + bundle); assert status == 200, status
    return bundle, js

cmd = sys.argv[1:] or []
lock = pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a'); fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
if cmd[:1] == ['smoke']:
    image = cmd[1]; assert IMAGE_RE.fullmatch(image), image
    if run(['docker', 'image', 'inspect', image]).returncode != 0:
        r = run(['docker', 'pull', image], timeout=900); assert r.returncode == 0, r.stderr[-400:]
    name = 'newapi-smoke-' + secrets.token_hex(3); data = P / ('smoke-' + name); data.mkdir(mode=0o700)
    shutil.copy(FIXTURE / 'probe.db', data / 'probe.db'); os.chmod(data / 'probe.db', 0o600)
    auth = json.loads((FIXTURE / 'auth-private.json').read_text()); uid = int(auth['user_id'])
    now = int(time.time()); other = json.dumps({'status_code': '403', 'error_code': 'bad_response_status_code', 'admin_info': {'channel_id': 64}})
    db = sqlite3.connect(data / 'probe.db')
    db.execute('update users set role=1, status=1 where id=?', (uid,))
    db.execute('insert into logs (user_id, created_at, type, content, username, token_name, model_name, quota, channel_id, other) values (?,?,?,?,?,?,?,?,?,?)', (uid, now, 5, UPSTREAM_CONTENT, 'probeadmin', 'api', 'Seedance2.0-N17', 0, 64, other))
    db.execute('insert into logs (user_id, created_at, type, content, username, token_name, model_name, quota, channel_id, other) values (?,?,?,?,?,?,?,?,?,?)', (uid, now + 1, 5, QUOTA_CONTENT, 'probeadmin', 'api', 'Seedance2.0-N17', 0, 64, other))
    db.commit(); db.close()
    port = str(18000 + int(secrets.token_hex(2), 16) % 2000)
    r = run(['docker', 'run', '-d', '--name', name, '-p', f'127.0.0.1:{port}:3000', '-e', 'SQLITE_PATH=/data/probe.db', '-e', 'SESSION_SECRET=' + secrets.token_hex(32), '-v', str(data) + ':/data', image]); assert r.returncode == 0, r.stderr[-400:]
    base = f'http://127.0.0.1:{port}'
    try:
        version = None
        for _ in range(60):
            status, body = http(base + '/api/status', timeout=3)
            if status == 200: version = json.loads(body)['data'].get('version'); break
            time.sleep(1)
        assert version == image.split(':', 1)[1], ('smoke version mismatch', version)
        bundle, js = bundle_of(base)
        assert all(s.encode() in js for s in BUNDLE_STRINGS), 'new frontend strings missing from bundle'
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
        login = urllib.request.Request(base + '/api/user/login', data=json.dumps({'username': auth['username'], 'password': auth['password']}).encode(), headers={'Content-Type': 'application/json', 'Origin': base, 'User-Agent': 'Mozilla/5.0'})
        with opener.open(login, timeout=15) as response: logged = json.load(response)
        assert logged.get('success'), 'fixture login rejected'
        token = logged['data']['access_token']
        headers = {'Authorization': 'Bearer ' + token, 'New-Api-User': str(uid)}
        status, body = http(base + '/api/log/self?p=0&page_size=50&type=0', headers=headers); assert status == 200, (status, body[:200])
        items = json.loads(body)['data']['items']
        by_content = {item['content']: item for item in items}
        quota = next((item for item in items if 'Insufficient balance' in item['content']), None)
        upstream = next((item for item in items if item['content'] == 'Request failed'), None)
        assert quota is not None, [item['content'] for item in items]
        assert '¥0.221178' in quota['content'] and '¥0.572000' in quota['content'], quota['content']
        assert 'http' not in json.dumps(quota) and 'supplier.example' not in json.dumps(quota), 'upstream text in quota view'
        parts = json.loads(quota['other']).get('content_parts'); assert parts and parts[0]['key'].startswith('Insufficient balance'), parts
        assert upstream is not None, [item['content'] for item in items]
        assert 'supplier.example' not in json.dumps(upstream) and '10.0.0.1' not in json.dumps(upstream), 'upstream text leaked'
        result = {'passed': True, 'image': image, 'version': version, 'bundle': bundle, 'user_log_quota_reason': quota['content'], 'user_log_upstream_hidden': upstream['content'], 'role': 1}
        o.write_journal(P / 'smoke.json', result); print(json.dumps(result, ensure_ascii=False))
    finally:
        run(['docker', 'rm', '-f', name])
elif cmd[:1] == ['activate']:
    smoke = json.loads((P / 'smoke.json').read_text()); assert smoke['passed'], 'smoke missing'
    image = smoke['image']; assert IMAGE_RE.fullmatch(image) and run(['docker', 'image', 'inspect', image]).returncode == 0
    current = json.loads(http('http://127.0.0.1:12211/api/status')[1])['data']['version']; assert current == OLD_IMAGE.split(':', 1)[1], ('live version changed', current)
    compose = COMPOSE.read_text(); assert compose.count(OLD_IMAGE) == 1, 'compose image line changed'
    release = pathlib.Path('/opt/proxy/newapi/releases') / ('user-log-reason-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')); release.mkdir(mode=0o700)
    before = snapshot(); others_before = containers()
    o.write_journal(release / 'before.json', {'snapshot': before, 'containers': others_before, 'image': OLD_IMAGE}); (release / 'docker-compose.yml.before').write_text(compose)
    inflight = o.read("select count(*) from tasks where status not in ('SUCCESS','FAILURE')"); o.write_journal(release / 'progress.json', {'stage': 'switching', 'inflight_tasks': inflight})
    COMPOSE.write_text(compose.replace(OLD_IMAGE, image))
    r = run(['sh', '/opt/proxy/start.sh'], timeout=600); (release / 'start.log').write_text(r.stdout + '\n' + r.stderr); assert r.returncode == 0, (r.stdout[-300:], r.stderr[-300:])
    version = json.loads(http('http://127.0.0.1:12211/api/status')[1])['data']['version']; assert version == image.split(':', 1)[1], ('live version', version)
    bundle, js = bundle_of('http://127.0.0.1:12211'); assert all(s.encode() in js for s in BUNDLE_STRINGS), 'live bundle lacks the new strings'
    after = snapshot(); assert after == before, ('configuration changed', {k: (before[k], after[k]) for k in before if before[k] != after[k]})
    others_after = containers(); assert others_after == others_before, ('other containers changed', {k: (others_before[k], others_after[k]) for k in others_before if others_before[k] != others_after[k]})
    anon = http('http://127.0.0.1:12211/api/task/self?p=0&page_size=1')[0]; assert anon in (401, 403), ('anonymous task listing not denied', anon)
    result = {'deployed': True, 'version': version, 'image': image, 'image_id': run(['docker', 'inspect', image, '--format', '{{.Id}}']).stdout.strip(), 'frontend_bundle': bundle, 'healthy': True, 'configuration_unchanged': True, 'other_containers_untouched': True, 'backup': str(release)}
    o.write_journal(release / 'activation.json', result); o.write_journal(P / 'result.json', result); print(json.dumps(result, ensure_ascii=False))
else:
    raise SystemExit('usage: deploy.py smoke <image> | activate')
