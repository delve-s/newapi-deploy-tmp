"""Validate the candidate against the running gateway image, on an internal network.

Only cloned fixture databases are written. No production SQL or supplier request.
The caller installs the finished validation package into the given directory.
"""
import datetime
import hashlib
import http.cookiejar
import inspect
import json
import os
import pathlib
import secrets
import sqlite3
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from decimal import Decimal, ROUND_HALF_UP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.umask(0o077)
PACKAGE = pathlib.Path(sys.argv[1]).resolve()
STAMP = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
ROOT = PACKAGE / ('isolated-' + STAMP)
ROOT.mkdir(mode=0o755)
DATA = ROOT / 'data'
DATA.mkdir(mode=0o700)
STATE = ROOT / 'state'
STATE.mkdir(mode=0o700)
os.chown(STATE, 101, 101)
FIXTURE = pathlib.Path('/opt/proxy/newapi/ops-backups/n15-assets-20261114T021558Z/isolated')
AUTH = json.loads((FIXTURE / 'auth-private.json').read_text())
SOURCE = (PACKAGE / 'n16-video.mjs').read_text()
CATALOG = json.loads((PACKAGE / 'n16-catalog.json').read_text())
NETWORK = 'n16-check-' + secrets.token_hex(4)
HOST = NETWORK + '-host'
MOCK = NETWORK + '-mock'
FILTER = NETWORK + '-filter'
HOST_URL = ''
USER_ID = 2
DASHBOARD_TOKEN = ''
OTHER_KEY = 'sk-' + secrets.token_hex(24)
DEFAULT_KEY = 'sk-' + secrets.token_hex(24)
MEDIA_BYTES = b'\x00\x00\x00\x18ftypmp42' + bytes(range(256)) * 8
user_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
containers = []
network_created = False


def run(args, timeout=40):
    process = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if process.returncode:
        (ROOT / 'restricted-command-error.log').write_text(process.stdout + process.stderr)
        raise RuntimeError('isolated command failed; diagnostic retained')
    return process.stdout


class Mock(BaseHTTPRequestHandler):
    counts = {'upload': 0, 'audit': 0, 'create': 0, 'poll': 0}
    tasks = {}

    def log_message(self, *_):
        pass

    def reply(self, value):
        (ROOT / 'counts.json').write_text(json.dumps(self.counts))
        raw = json.dumps(value).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        assert self.headers.get('Authorization') == 'Bearer fixture-key'
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path.endswith('/assetUpload'):
            self.counts['upload'] += 1
            return self.reply({'assetId': 'asset-' + str(self.counts['upload']), 'status': 'PROCESSING'})
        if self.path.endswith('/assetDetail'):
            self.counts['audit'] += 1
            return self.reply({'assetId': body['assetId'], 'status': 'ACTIVE'})
        if self.path.endswith('/v2/model-center/tasks'):
            self.counts['create'] += 1
            for field in ['reference_images', 'reference_videos', 'reference_audios', 'first_image', 'last_image']:
                for value in body.get(field, []):
                    assert value.startswith('assetId://asset-')
            task_id = 'mcp_' + str(self.counts['create'])
            self.tasks[task_id] = body
            if body['prompt']=='simulate-uncertain':
                self.send_response(200);self.end_headers();self.wfile.write(b'not-json');return
            return self.reply({'id': task_id, 'status': 'queued', 'amount': 123})
        self.send_error(404)

    def do_GET(self):
        if self.path.startswith('/media/'):
            return self.media()
        task_id = self.path.rsplit('/', 1)[-1]
        assert task_id in self.tasks
        self.counts['poll'] += 1
        if self.tasks[task_id]['prompt']=='simulate-failure':return self.reply({'id':task_id,'status':'failed','error':'supplier-canary.invalid balance'})
        if self.tasks[task_id]['prompt']=='simulate-missing-usage':return self.reply({'id':task_id,'status':'completed','video_url':'https://supplier-canary.invalid/video','amount':123})
        return self.reply({'id': task_id, 'status': 'completed', 'usage': {'prompt_tokens':100,'completion_tokens':194400,'total_tokens':194500}, 'usage.total_tokens':[], 'video_url': 'https://' + self.headers['Host'] + '/media/' + task_id + '.mp4', 'amount': 123, 'error': 'supplier-canary.invalid balance'})

    def do_HEAD(self):
        return self.media()

    def media(self):
        assert self.headers.get('Authorization') is None
        assert self.headers.get('Cookie') is None
        raw = MEDIA_BYTES
        start,end=0,len(raw)-1
        ranged=self.headers.get('Range')
        if ranged:
            parts=ranged.removeprefix('bytes=').split('-')
            start=int(parts[0]);end=int(parts[1]) if parts[1] else len(raw)-1
        self.send_response(206 if ranged else 200)
        self.send_header('Content-Type','video/mp4; name="supplier-canary.invalid"')
        self.send_header('X-Supplier','supplier-canary.invalid')
        self.send_header('Content-Location','https://supplier-canary.invalid/private')
        self.send_header('Content-Disposition','attachment; filename="supplier-canary.invalid.mp4"')
        self.send_header('Accept-Ranges','bytes')
        self.send_header('Content-Length',str(end-start+1))
        if ranged:self.send_header('Content-Range',f'bytes {start}-{end}/{len(raw)}')
        self.end_headers()
        if self.command!='HEAD':self.wfile.write(raw[start:end+1])


def api(path, body=None, timeout=30, key=None):
    request = urllib.request.Request(HOST_URL + path, data=None if body is None else json.dumps(body).encode(), headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (key or AUTH['gateway_key'])})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)


def user_api(path, body=None):
    headers={'Content-Type':'application/json','New-Api-User':str(USER_ID)}
    if DASHBOARD_TOKEN:headers['Authorization']='Bearer '+DASHBOARD_TOKEN
    request=urllib.request.Request(HOST_URL+path,data=None if body is None else json.dumps(body).encode(),headers=headers)
    try:
        with user_opener.open(request,timeout=20) as response:return response.status,json.load(response)
    except urllib.error.HTTPError as error:return error.code,json.load(error)


def db(sql, params=()):
    with sqlite3.connect(DATA / 'probe.db', timeout=5) as connection:
        return connection.execute(sql, params).fetchall()


try:
    live = json.loads(run(['docker', 'inspect', 'new-api']))[0]
    runtime = json.loads(run(['docker', 'inspect', 'n15-safe-upstream']))[0]
    run(['docker', 'network', 'create', '--internal', NETWORK])
    network_created = True
    # Compile with the actual production binary without attaching its databases.
    assert (PACKAGE/'new-api-candidate').is_file(), 'candidate host required for opt-in billing hold'
    lint = run(['docker', 'run', '--rm', '--network', 'none', '-v', str(PACKAGE) + ':/candidate:ro', '--entrypoint', '/candidate/new-api-candidate', live['Image'], 'plugin', 'lint', '/candidate/n16-video.mjs'])
    (ROOT / 'plugin-lint.txt').write_text(lint)
    cert = ROOT / 'mock-cert.pem'
    key = ROOT / 'mock-key.pem'
    run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', str(key), '-out', str(cert), '-days', '1', '-subj', '/CN=N16 isolated mock', '-addext', 'subjectAltName=DNS:' + MOCK])
    cert.chmod(0o644)
    source = 'import pathlib,json,ssl\nfrom http.server import BaseHTTPRequestHandler,ThreadingHTTPServer\nROOT=pathlib.Path("/mock")\nMEDIA_BYTES='+repr(MEDIA_BYTES)+'\n' + inspect.getsource(Mock) + '\ns=ThreadingHTTPServer(("0.0.0.0",18443),Mock)\ntls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain("/mock/mock-cert.pem","/mock/mock-key.pem");s.socket=tls.wrap_socket(s.socket,server_side=True);s.serve_forever()\n'
    (ROOT / 'mock.py').write_text(source)
    run(['docker', 'run', '-d', '--name', MOCK, '--network', NETWORK, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '-v', str(ROOT) + ':/mock:rw', '--entrypoint', 'python3', 'sha256:7ed9eb732b1121af26aed47e540a8cdfb86cbe75e3bbd5a416e8c5a635641c6c', '/mock/mock.py'])
    containers.append(MOCK)
    config = ROOT / 'config.json'
    config.write_text(json.dumps({'upstream': 'https://' + MOCK + ':18443/kyyReactApiServer'}))
    config.chmod(0o644)
    # The plugin's mandatory internal host is an alias only inside this network.
    run(['docker', 'run', '-d', '--name', FILTER, '--network', NETWORK, '--network-alias', 'n16-safe-upstream', '--user', '101:101', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '-e', 'SSL_CERT_FILE=/app/mock-cert.pem', '-v', str(PACKAGE / 'n16-safe-upstream') + ':/app/n16-safe-upstream:ro', '-v', str(config) + ':/app/config.json:ro', '-v', str(cert) + ':/app/mock-cert.pem:ro', '-v', str(STATE) + ':/app/state:rw', '--entrypoint', '/app/n16-safe-upstream', runtime['Image']])
    containers.append(FILTER)
    old = sqlite3.connect(FIXTURE / 'probe.db')
    connection = sqlite3.connect(DATA / 'probe.db')
    old.backup(connection)
    old.close()
    models = [row['model'] for row in CATALOG['models']]
    connection.execute('delete from tasks')
    password=connection.execute('select password from users where id=1').fetchone()[0]
    for uid in [2,3]:
        connection.execute('insert into users(id,username,password,display_name,role,status,quota,used_quota,request_count,"group",setting) values(?,?,?,?,1,1,1000000000,0,0,?,?)',(uid,'n16-review-'+str(uid),password,'isolated normal user','video_stable','{}'))
    connection.execute('update users set quota=1000000000,used_quota=0,request_count=0,status=1')
    connection.execute('update tokens set status=1,expired_time=-1,remain_quota=1000000000,used_quota=0,unlimited_quota=1,model_limits_enabled=0')
    connection.execute('update tokens set user_id=2,"group"=?,cross_group_retry=0,auto_groups=?',('video_stable',''))
    connection.row_factory=sqlite3.Row
    template=dict(connection.execute('select * from tokens limit 1').fetchone())
    for uid,key,group in [(3,OTHER_KEY,'video_stable'),(2,DEFAULT_KEY,'default')]:
        row={**template,'user_id':uid,'key':key.removeprefix('sk-'),'group':group}
        row.pop('id')
        connection.execute('insert into tokens('+','.join('"'+k+'"' for k in row)+') values('+','.join('?' for _ in row)+')',list(row.values()))
    connection.execute('update channels set status=2')
    connection.execute('update channels set status=1,base_url=?,key=?,models=?,"group"=?,setting=?,settings=?,priority=100,auto_ban=0 where id=2', ('http://n16-safe-upstream:8080', 'fixture-key', ','.join(models),'video_stable', json.dumps({'task_plugin_key': 'n16-video'}), '{}'))
    connection.execute('delete from abilities')
    for model in models:
        connection.execute('insert into abilities ("group",model,channel_id,enabled,priority,weight) values (?,?,?,?,?,?)', ('video_stable', model, 2, 1, 100, 1))
    connection.execute('update task_plugins set active=0,enabled=0')
    connection.execute('insert into task_plugins (key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values (?,?,?,?,?,?,?,?,?,?)', ('n16-video', 1, '1.1.0', SOURCE, hashlib.sha256(SOURCE.encode()).hexdigest(), '', 1, 1, int(time.time()), 'isolated validation only'))
    for option, value in [('billing_setting.billing_mode', {row['model']: 'tiered_expr' for row in CATALOG['models']}), ('billing_setting.billing_expr', {row['model']: row['expression'] for row in CATALOG['models']}), ('fetch_setting.allowed_ports', ['8080', '18443'])]:
        connection.execute('insert or replace into options (key,value) values (?,?)', (option, json.dumps(value)))
    # Only the closed mock network can be reached. No production SSRF policy changes.
    for option,value in [('GroupRatio',{'default':1,'video_stable':1}),('UserUsableGroups',{'video_stable':'视频（稳定）','default':''}),('fetch_setting.allow_private_ip',True),('fetch_setting.domain_filter_mode',True),('fetch_setting.domain_list',[MOCK,'n16-safe-upstream'])]:
        connection.execute('insert or replace into options (key,value) values (?,?)',(option,json.dumps(value)))
    connection.commit()
    connection.close()
    run(['docker', 'run', '-d', '--name', HOST, '--network', NETWORK, '-e', 'SSL_CERT_FILE=/candidate/mock-cert.pem','-e', 'SQLITE_PATH=/data/probe.db', '-e', 'SESSION_SECRET=' + secrets.token_hex(32), '-e', 'BATCH_UPDATE_ENABLED=false', '-e', 'NODE_TYPE=master', '-e', 'TASK_POLL_INTERVAL=2', '-v', str(DATA) + ':/data','-v',str(cert)+':/candidate/mock-cert.pem:ro','-v',str(PACKAGE/'new-api-candidate')+':/new-api:ro', live['Image']])
    containers.append(HOST)
    info = json.loads(run(['docker', 'inspect', HOST]))[0]
    HOST_URL = 'http://' + info['NetworkSettings']['Networks'][NETWORK]['IPAddress'] + ':3000'
    deadline = time.monotonic() + 45
    while True:
        try:
            urllib.request.urlopen(HOST_URL + '/api/status', timeout=2).close()
            break
        except Exception:
            if time.monotonic() > deadline:
                raise RuntimeError('isolated host startup timed out')
            time.sleep(1)
    code,login=user_api('/api/user/login',{'username':'n16-review-2','password':AUTH['password']})
    assert code==200 and login.get('success'), 'normal-user login failed'
    DASHBOARD_TOKEN=login['data']['access_token']
    assert user_api('/api/user/self')[0]==200, 'ordinary JWT session must authenticate before generation checks'
    before = db('select used_quota from users where id=2')[0][0]
    tasks = []
    requests=[]
    for item in CATALOG['models']:
        for resolution in item['prices_cny_per_million']:
            for video in [False,True]:
                request={'model':item['model'],'resolution':resolution,'prompt':'isolated mixed reference' if video else 'isolated plain','duration':5}
                if video:request.update(images=['https://media.invalid/image.png'],videos=['https://media.invalid/video.mp4'],audios=['https://media.invalid/audio.mp3'])
                requests.append(request)
    submitted=[]
    for request in requests:
        status, created = api('/v1/videos', request)
        (ROOT / 'last-create.json').write_text(json.dumps({'status': status, 'response': created}))
        assert status == 200 and str(created.get('id', '')).startswith('task_'), 'submission failed'
        task_id = created['id']
        submitted.append((request,task_id))
    for request,task_id in submitted:
        deadline = time.monotonic() + 120
        while True:
            status, value = api('/v1/videos/' + task_id)
            assert status == 200 and value.get('status') != 'failed', 'task failed'
            if value.get('status') == 'completed':
                break
            if time.monotonic() > deadline:
                raise RuntimeError('isolated task settlement timed out')
            time.sleep(2)
        assert value['usage']['total_tokens'] == 194400
        assert value['url'] == '/v1/videos/' + task_id + '/content'
        serialized = json.dumps(value)
        assert all(marker not in serialized for marker in ['supplier-canary', 'sd_2.0_mini_discount', 'amount', 'balance'])
        quota = db('select quota from tasks where task_id=?', (task_id,))[0][0]
        item=next(m for m in CATALOG['models'] if m['model']==request['model'])
        cny = Decimal(str(item['prices_cny_per_million'][request['resolution']]['with_reference_video' if request.get('videos') else 'no_reference_video']))
        expected = int((Decimal(194400) * cny / Decimal('7.3') / 1000000 * 500000).quantize(Decimal(1), rounding=ROUND_HALF_UP))
        assert quota == expected, ('incorrect billing quota', quota, expected)
        tasks.append({'public_id': task_id,'model':request['model'],'resolution':request['resolution'], 'quota': quota, 'has_reference_video': bool(request.get('videos'))})
        assert api('/v1/models',key=OTHER_KEY)[0]==200, 'other fixture credential must authenticate'
        foreign_status,foreign_body=api('/v1/videos/'+task_id,key=OTHER_KEY)
        assert foreign_status in (403,404) or foreign_status==400 and foreign_body.get('code')=='task_not_exist', ('foreign task access',foreign_status,foreign_body)
        for method,range_header,expected_status in [('GET',None,200),('HEAD',None,200),('GET','bytes=0-31',206)]:
            headers={'Authorization':'Bearer '+AUTH['gateway_key']}
            if range_header:headers['Range']=range_header
            req=urllib.request.Request(HOST_URL+value['url'],method=method,headers=headers)
            with urllib.request.urlopen(req,timeout=20) as response:
                data=response.read()
                assert response.status==expected_status
                assert data==(b'' if method=='HEAD' else MEDIA_BYTES[:32] if range_header else MEDIA_BYTES)
                assert 'supplier-canary' not in str(response.headers).lower()
                assert not response.headers.get('Location')
    after = db('select used_quota from users where id=2')[0][0]
    assert after - before == sum(row['quota'] for row in tasks)
    counts = json.loads((ROOT / 'counts.json').read_text())
    assert counts['create'] == len(requests) and counts['upload'] == len(requests)//2*3 and counts['audit'] == counts['upload']
    assert api('/v1/videos',requests[0],key=DEFAULT_KEY)[0]!=200
    held=[]
    for prompt in ['simulate-uncertain','simulate-missing-usage','simulate-failure']:
        code,created=api('/v1/videos',{'model':models[0],'prompt':prompt,'duration':5})
        assert code==200
        task_id=created['id'];deadline=time.monotonic()+90
        while True:
            code,value=api('/v1/videos/'+task_id)
            state_row=db('select status,quota,private_data from tasks where task_id=?',(task_id,))[0]
            state=json.loads(state_row[2]).get('plugin_state',{})
            done=value.get('status')=='failed' if prompt=='simulate-failure' else state.get('reconciliation_required') is True
            if done:break
            if time.monotonic()>deadline:raise RuntimeError('exception-path validation timed out')
            time.sleep(1)
        if prompt=='simulate-failure':
            assert state_row[0]=='FAILURE' and state_row[1]==0
        else:
            assert state_row[1]>0 and state.get('_billing_hold') is True
            held.append(task_id)
        assert 'supplier-canary' not in json.dumps(value)
    assert len(held)==2
    for task_id in held:
        db('update tasks set submit_time=? where task_id=?',(int(time.time())-74*3600,task_id))
    time.sleep(3)
    for task_id in held:
        row=db('select status,quota from tasks where task_id=?',(task_id,))[0]
        assert row[0] not in ('SUCCESS','FAILURE') and row[1]>0
    private=['supplier-canary','sd_2.0_mini_discount',MOCK,'assetId://','Bearer fixture']
    checked=[]
    for path in ['/api/log/self/?p=0&page_size=100','/api/audit/self','/api/task/self?p=0&page_size=100']:
        status,value=user_api(path)
        assert status==200, ('normal-user endpoint failed',path,status)
        serialized=json.dumps(value)
        assert all(marker not in serialized for marker in private), ('public leak',path)
        checked.append(path)
    assert user_api('/api/channel/')[0] in (401,403)
    for path in ['/v1/videos/'+tasks[0]['public_id'],'/v1/videos/'+tasks[0]['public_id']+'/content']:
        try:
            urllib.request.urlopen(HOST_URL+path,timeout=10)
            raise AssertionError('anonymous access unexpectedly permitted')
        except urllib.error.HTTPError as error:assert error.code in (401,403)
    report = {'passed': True,'normal_user_role':1,'group':'video_stable','media_get_head_range':True,'cross_user_denied':True,'exception_paths':['uncertain_submit_held','missing_usage_held','definitive_failure_refunded'],'checked_user_endpoints':checked, 'production_changed': False, 'real_supplier_calls': 0, 'actual_live_image': live['Image'],'candidate_binary_hash':hashlib.sha256((PACKAGE/'new-api-candidate').read_bytes()).hexdigest(), 'source_hash': hashlib.sha256((PACKAGE / 'n16-video.mjs').read_bytes()).hexdigest(), 'catalogue_hash': hashlib.sha256((PACKAGE / 'n16-catalog.json').read_bytes()).hexdigest(), 'boundary_hash': hashlib.sha256((PACKAGE / 'n16-safe-upstream').read_bytes()).hexdigest(), 'plugin_lint': lint.strip(), 'measured_token_settlement': tasks, 'success_counts': counts, 'counts':json.loads((ROOT/'counts.json').read_text()), 'root': str(ROOT)}
    (ROOT / 'validation-result.json').write_text(json.dumps(report, indent=2))
    (PACKAGE / 'validated.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report), flush=True)
finally:
    for name in containers:
        try:
            (ROOT / (name + '.log')).write_text(run(['docker', 'logs', '--tail', '100', name]))
        except Exception:
            pass
    # Only the unique temporary names recorded by this invocation are removed.
    for name in reversed(containers):
        subprocess.run(['docker', 'rm', '-f', name], capture_output=True)
    if network_created:
        subprocess.run(['docker', 'network', 'rm', NETWORK], capture_output=True)
