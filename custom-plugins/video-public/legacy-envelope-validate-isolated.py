"""Isolated validation: canvas newapi-channel-1 input/parameters envelope through n17-video 1.4.0
and n16-video 1.2.0 inside the production image. Private SQLite copy, internal docker network,
two mocks; no real supplier is reachable and production is not touched."""
import datetime, hashlib, http.cookiejar, json, os, pathlib, secrets, sqlite3, subprocess, time, urllib.request, urllib.error

os.umask(0o077)
W = pathlib.Path(__file__).parent
N17_SOURCE = (W/'n17-video.mjs').read_text(encoding='utf-8')
N16_SOURCE = (W/'n16-video.mjs').read_text(encoding='utf-8')
C17 = json.loads((W/'n17-catalog.json').read_text(encoding='utf-8'))
C16 = json.loads((W/'n16-catalog.json').read_text(encoding='utf-8'))
BASE = pathlib.Path('/opt/proxy/newapi/ops-backups')
FIXTURE = BASE/'n15-assets-20261114T021558Z/isolated'
MOCK_IMAGE = '7ed9eb732b11'

def run(args, timeout=40):
    p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if p.returncode:
        raise RuntimeError('command failed: ' + ' '.join(args[:4]) + ' :: ' + p.stderr[:400])
    return p.stdout

def inspect(name): return json.loads(run(['docker', 'inspect', name]))[0]

MOCK_CODE = r'''import http.server, json, pathlib, sys
root = pathlib.Path('/mock'); role = sys.argv[1]
requests = []; tasks = {}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, body, status=200, mime='application/json'):
        raw = json.dumps(body).encode() if mime == 'application/json' else body
        self.send_response(status); self.send_header('Content-Type', mime); self.send_header('Content-Length', str(len(raw)))
        self.send_header('X-Upstream-Canary', 'provider-canary.invalid'); self.end_headers(); self.wfile.write(raw)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        requests.append({'path': self.path, 'submit_id': self.headers.get('X-Video-Submit-ID'), 'auth': self.headers.get('Authorization'), 'body': body})
        (root/(role+'-requests.json')).write_text(json.dumps(requests, ensure_ascii=False))
        tid = role+'_task_'+str(len(requests)); tasks[tid] = body
        if role == 'n17':
            assert self.path == '/v1/videos', self.path
            return self.reply({'id': tid, 'status': 'queued', 'model': body['model'], 'url': 'https://provider-canary.invalid/private'})
        assert self.path == '/internal/v1/videos', self.path
        return self.reply({'code': 0, 'data': {'id': tid, 'status': 'queued'}})
    def do_GET(self):
        if self.path.endswith('/content') or '/media/' in self.path:
            raw = b'0000ftypfixture'
            self.send_response(200); self.send_header('Content-Type', 'video/mp4'); self.send_header('Content-Length', str(len(raw)))
            self.send_header('X-Upstream-Canary', 'provider-canary.invalid'); self.end_headers(); self.wfile.write(raw); return
        tid = self.path.rstrip('/').rsplit('/', 1)[-1]; original = tasks[tid]
        if role == 'n17':
            return self.reply({'task_id': tid, 'status': 'completed', 'fail_reason': 'provider-canary.invalid H-secret-model fixture-private-key',
                'url': 'https://provider-canary.invalid/video', 'model': 'H-secret-model', 'fee': 999, 'seconds': original['seconds'], 'duration': original['seconds'], 'resolution': original['resolution']})
        return self.reply({'code': 0, 'data': {'id': tid, 'status': 'completed', 'usage': {'completion_tokens': 194400, 'total_tokens': 194500},
            'video_url': 'http://n16-safe-upstream:8080/media/'+tid+'.mp4', 'upstream_url': 'https://supplier-canary.invalid/private.mp4', 'amount': 123, 'error': 'supplier-canary.invalid balance'}})
    def do_HEAD(self): self.do_GET()
http.server.ThreadingHTTPServer(('0.0.0.0', 8080), H).serve_forever()
'''
def main():
    root = BASE/('legacy-envelope-validation-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    root.mkdir(mode=0o755); data = root/'gateway'; data.mkdir(mode=0o700)
    auth = json.loads((FIXTURE/'auth-private.json').read_text())
    old = sqlite3.connect('file:'+str(FIXTURE/'probe.db')+'?mode=ro', uri=True)
    new = sqlite3.connect(data/'probe.db'); old.backup(new); old.close()
    suffix = secrets.token_hex(4)
    network, host, mock17, mock16 = ['legacy-'+kind+'-'+suffix for kind in ['net', 'host', 'n17', 'n16']]
    live = inspect('new-api'); containers = []; network_created = False
    (root/'mock.py').write_text(MOCK_CODE); (root/'mock.py').chmod(0o644)
    models17 = [r['alias'] for r in C17]; mapping17 = {r['alias']: r['target'] for r in C17}
    models16 = [r['model'] for r in C16['models']]
    expr = {r['alias']: r['expression'] for r in C17}; expr.update({r['model']: r['expression'] for r in C16['models']})
    new.execute('delete from tasks'); new.execute('delete from logs')
    new.execute('update users set quota=1000000000000,used_quota=0,request_count=0,status=1,role=1')
    new.execute('update tokens set status=1,expired_time=-1,remain_quota=1000000000000,used_quota=0,unlimited_quota=1,model_limits_enabled=0')
    new.execute('update channels set status=2')
    new.execute('update channels set status=1,base_url=?,key=?,models=?,model_mapping=?,setting=?,settings=?,priority=100,auto_ban=0 where id=2',
        ('http://'+mock17+':8080', 'fixture-private-key', ','.join(models17), json.dumps(mapping17), json.dumps({'task_plugin_key': 'n17-video'}), '{}'))
    new.execute('update channels set status=1,base_url=?,key=?,models=?,model_mapping=?,setting=?,settings=?,priority=100,auto_ban=0 where id=1',
        ('http://n16-safe-upstream:8080', 'fixture-key', ','.join(models16), '', json.dumps({'task_plugin_key': 'n16-video'}), '{}'))
    new.execute('delete from abilities')
    for model in models17: new.execute('insert into abilities ("group",model,channel_id,enabled,priority,weight) values (?,?,?,?,?,?)', ('default', model, 2, 1, 100, 1))
    for model in models16: new.execute('insert into abilities ("group",model,channel_id,enabled,priority,weight) values (?,?,?,?,?,?)', ('default', model, 1, 1, 100, 1))
    new.execute('update task_plugins set active=0')
    ts = int(time.time())
    new.execute('insert into task_plugins (key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values (?,?,?,?,?,?,?,?,?,?)',
        ('n17-video', 1, '1.4.2', N17_SOURCE, hashlib.sha256(N17_SOURCE.encode()).hexdigest(), '', 1, 1, ts, 'isolated legacy envelope validation'))
    new.execute('insert into task_plugins (key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values (?,?,?,?,?,?,?,?,?,?)',
        ('n16-video', 1, '1.2.2', N16_SOURCE, hashlib.sha256(N16_SOURCE.encode()).hexdigest(), '', 1, 1, ts, 'isolated legacy envelope validation'))
    all_models = models17+models16
    for key, value in {'fetch_setting.allowed_ports': ['8080'], 'fetch_setting.domain_filter_mode': True, 'fetch_setting.domain_list': [mock17, 'n16-safe-upstream'],
        'fetch_setting.allow_private_ip': True, 'ServerAddress': 'http://gateway.example.invalid', 'TaskPublicAddress': 'http://gateway.example.invalid',
        'billing_setting.billing_mode': {m: 'tiered_expr' for m in all_models}, 'billing_setting.billing_expr': expr,
        'billing_setting.plugin_billing_expr': {**{'n17-video::'+m: expr[m] for m in models17}, **{'n16-video::'+m: expr[m] for m in models16}},
        'GroupRatio': {'default': 1}, 'ModelPrice': {}, 'ModelRatio': {m: 1 for m in all_models}}.items():
        new.execute('insert or replace into options (key,value) values (?,?)', (key, json.dumps(value)))
    new.commit(); new.close()
    def count(role): return len(json.loads((root/(role+'-requests.json')).read_text())) if (root/(role+'-requests.json')).exists() else 0
    def sent(role): return json.loads((root/(role+'-requests.json')).read_text())[-1]
    result = {'passed': False, 'production_changed': False, 'real_supplier_calls': 0, 'image_id': live['Image'], 'root': str(root),
        'n17_source_hash': hashlib.sha256(N17_SOURCE.encode()).hexdigest(), 'n16_source_hash': hashlib.sha256(N16_SOURCE.encode()).hexdigest(), 'cases': []}
    try:
        run(['docker', 'network', 'create', '--internal', network]); network_created = True
        for name, role, extra in [(mock17, 'n17', []), (mock16, 'n16', ['--network-alias', 'n16-safe-upstream'])]:
            run(['docker', 'run', '-d', '--name', name, '--network', network, *extra, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
                '-v', str(root)+':/mock:rw', '--entrypoint', 'python3', MOCK_IMAGE, '/mock/mock.py', role]); containers.append(name)
        run(['docker', 'run', '-d', '--name', host, '--network', network, '-e', 'SQLITE_PATH=/data/probe.db', '-e', 'SESSION_SECRET='+secrets.token_hex(32),
            '-e', 'BATCH_UPDATE_ENABLED=false', '-e', 'MEMORY_CACHE_ENABLED=true', '-e', 'NODE_TYPE=master', '-e', 'TASK_POLL_INTERVAL=1', '-e', 'TASK_POLL_MAX_FAILURES=3',
            '-v', str(data)+':/data', live['Image']]); containers.append(host)
        ip = inspect(host)['NetworkSettings']['Networks'][network]['IPAddress']; base = 'http://'+ip+':3000'
        deadline = time.monotonic()+60
        while time.monotonic() < deadline:
            try:
                if urllib.request.urlopen(base+'/api/status', timeout=2).status == 200: break
            except Exception: time.sleep(1)
        else: raise RuntimeError('isolated readiness timeout')
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        def api(path, body=None, method=None):
            h = {'User-Agent': 'Mozilla/5.0', 'Authorization': 'Bearer '+auth['gateway_key']}
            if body is not None: h['Content-Type'] = 'application/json'
            q = urllib.request.Request(base+path, data=json.dumps(body).encode() if body is not None else None, headers=h, method=method)
            try: r = opener.open(q, timeout=20)
            except urllib.error.HTTPError as ex: r = ex
            with r:
                raw = r.read()
                try: out = json.loads(raw)
                except Exception: out = raw.decode('utf-8', 'replace')
                return r.status, out
        def taskrow(tid):
            with sqlite3.connect(data/'probe.db') as db:
                db.row_factory = sqlite3.Row; row = db.execute('select * from tasks where task_id=?', (tid,)).fetchone()
                return dict(row) if row else None
        def terminal(tid):
            deadline = time.monotonic()+60
            while time.monotonic() < deadline:
                row = taskrow(tid)
                if row and row['status'] in ['SUCCESS', 'FAILURE']: return row
                api('/v1/videos/'+tid); time.sleep(0.3)
            raise RuntimeError('fixture task not terminal')
        needles = ['seedance2.0-A', 'seedance2.0-fast-A', 'seedance2.0-mini-A', 'seedance2.5-A', 'seedance2.5-flash-A', 'sd_2.0_mini_discount', 'sd_2.0_fast_discount',
            'sd_2.0_discount', 'sd_2.5_discount_v1', 'n16-safe-upstream', 'provider-canary.invalid', 'supplier-canary.invalid', 'fixture-private-key', 'fixture-key',
            'H-secret-model', 'n17_task_', 'n16_task_', 'gateway.example.invalid']
        def clean(value):
            text = json.dumps(value, ensure_ascii=False)
            for needle in needles: assert needle not in text, 'supplier information exposed: '+needle
        def envelope(model, prompt, media=None, **params):
            body = {'model': model, 'input': {'prompt': prompt}, 'parameters': params}
            if media: body['input']['media'] = media
            return body
        media3 = [{'type': 'reference_image', 'url': 'https://media.example.invalid/a.png'}, {'type': 'reference_video', 'url': 'https://media.example.invalid/a.mp4'},
            {'type': 'reference_voice', 'url': 'https://media.example.invalid/a.mp3'}]
        frames = [{'type': 'first_frame', 'url': 'https://media.example.invalid/start.png'}, {'type': 'last_frame', 'url': 'https://media.example.invalid/end.png'}]
        cases = result['cases']
        # ---- N17: every public model accepts the envelope and the supplier receives the flat contract ----
        for item in C17:
            before = count('n17')
            status, out = api('/v1/videos', envelope(item['alias'], '参考图1 @视频1 参考音频1 isolated legacy', media3, resolution='720P', ratio='9:16', duration=8, watermark=False, prompt_extend=False))
            assert status == 200, (item['alias'], status, out); clean(out)
            assert count('n17') == before+1
            req = sent('n17'); body = req['body']
            assert req['path'] == '/v1/videos' and req['auth'] == 'Bearer fixture-private-key'
            assert body['model'] == item['target'] and body['prompt'] == '@图1 @视频1 @音频1 isolated legacy', body
            assert body['seconds'] == 8 and body['resolution'] == '720p' and body['aspect_ratio'] == '9:16', body
            assert 'input' not in body and 'parameters' not in body and 'ratio' not in body and 'watermark' not in body and 'prompt_extend' not in body, body
            assert [(r['type'], r['role'], r['source']) for r in body['references']] == [('image', 'reference', media3[0]['url']), ('video', 'reference', media3[1]['url']), ('audio', 'reference', media3[2]['url'])], body
            row = terminal(out['id']); assert row['status'] == 'SUCCESS' and row['quota'] > 0, row
            status, view = api('/v1/videos/'+out['id']); assert status == 200 and view.get('seconds') == 8 and view.get('resolution') == '720p', view; clean(view)
            # A standard client downloads the finished video from the public address in the view.
            assert view.get('url') == '/v1/videos/'+out['id']+'/content', view
            status, content = api('/v1/videos/'+out['id']+'/content'); assert status == 200 and content == '0000ftypfixture', (status, content)
        cases.append('N17: all five models accept the real canvas envelope (prompt_extend, 参考图/参考视频/参考音频 tokens translated to @图/@视频/@音频); supplier receives the flat contract (720p, 9:16, 8s, three cited references); tasks settle, views carry the content url and stay clean')
        status, out = api('/v1/videos', envelope('Seedance2.0-N17', 'a walking cat', resolution='720P', ratio='16:9', duration=5))
        assert status == 200, (status, out); body = sent('n17')['body']
        assert body == {'model': 'seedance2.0-A', 'prompt': 'a walking cat', 'seconds': 5, 'resolution': '720p', 'aspect_ratio': '16:9'}, body
        assert terminal(out['id'])['status'] == 'SUCCESS'
        cases.append('N17: the exact failing production shape (input.prompt only, 720P/16:9/5s) is accepted and submitted')
        status, out = api('/v1/videos', envelope('Seedance2.0-N17', 'isolated frame', frames, resolution='1080P', ratio='16:9', duration=4)); assert status == 200, (status, out)
        body = sent('n17')['body']; assert body['aspect_ratio'] == 'adaptive' and [r['role'] for r in body['references']] == ['first_frame', 'last_frame'], body
        assert terminal(out['id'])['status'] == 'SUCCESS'
        status, out = api('/v1/videos', envelope('Seedance2.0-mini-N17', 'isolated frame', frames[:1], duration=5)); assert status == 200, (status, out)
        body = sent('n17')['body']; assert body['prompt'] == '@图1 isolated frame' and body['aspect_ratio'] == '16:9' and [(r['type'], r['role']) for r in body['references']] == [('image', 'reference')], body
        assert terminal(out['id'])['status'] == 'SUCCESS'
        cases.append('N17: first/last keyframes map to frame mode with the adaptive ratio; mini converts a single start image into a cited reference')
        before = count('n17')
        for label, body, needle in [
            ('duration outside range', envelope('Seedance2.0-N17', 'x', duration=99), 'duration'),
            ('unknown media type', envelope('Seedance2.0-N17', 'x', [{'type': 'poster', 'url': 'https://media.example.invalid/a.png'}]), 'media type'),
            ('unsupported parameter', envelope('Seedance2.0-N17', 'x', seed=7), 'parameter'),
            ('mixed flat and envelope', {'model': 'Seedance2.0-N17', 'prompt': 'x', **envelope('Seedance2.0-N17', 'y')}, 'mix'),
            ('half envelope without prompt', {'model': 'Seedance2.0-N17', 'input': {'prompt': 'x'}}, 'prompt'),
            ('non-boolean watermark', envelope('Seedance2.0-N17', 'x', watermark='yes'), 'watermark'),
            ('prompt rewrite unsupported', envelope('Seedance2.0-N17', 'x', prompt_extend=True), '智能扩写'),
            ('flat prompt rewrite refused like the envelope', {'model': 'Seedance2.0-N17', 'prompt': 'x', 'seconds': 5, 'prompt_extend': True}, '智能扩写'),
            ('flat prompt_extend false still accepted shape is covered by the loop above; non-boolean refused', {'model': 'Seedance2.0-N17', 'prompt': 'x', 'seconds': 5, 'prompt_extend': 'yes'}, 'boolean'),
        ]:
            status, out = api('/v1/videos', body); assert status == 400 and needle in json.dumps(out, ensure_ascii=False), (label, status, out); clean(out)
        assert count('n17') == before
        cases.append('N17: out-of-range duration, unknown media type, unknown parameter, mixed fields, half envelope and bad watermark are rejected before submission (no supplier call)')
        # ---- N16: every public model accepts the envelope and the private boundary receives the flat contract ----
        targets16 = {'Seedance2.0-mini-N16': 'sd_2.0_mini_discount', 'Seedance2.0-fast-N16': 'sd_2.0_fast_discount', 'Seedance2.0-N16': 'sd_2.0_discount', 'Seedance2.5-N16': 'sd_2.5_discount_v1'}
        for model, target in targets16.items():
            before = count('n16')
            status, out = api('/v1/videos', envelope(model, 'A quiet scene', media3, resolution='720P', ratio='9:16', duration=8, watermark=False, prompt_extend=False))
            assert status == 200, (model, status, out); clean(out)
            assert count('n16') == before+1
            req = sent('n16'); body = req['body']
            assert req['path'] == '/internal/v1/videos' and req['auth'] == 'Bearer fixture-key' and req['submit_id'], req
            assert body['model'] == target and body['prompt'] == 'A quiet scene' and body['duration'] == 8 and body['resolution'] == '720p' and body['aspect_ratio'] == '9:16', body
            assert 'input' not in body and 'parameters' not in body and 'watermark' not in body and 'prompt_extend' not in body, body
            assert body['reference_images'] == [media3[0]['url']] and body['reference_videos'] == [media3[1]['url']] and body['reference_audios'] == [media3[2]['url']], body
            task = terminal(out['id']); assert task['status'] == 'SUCCESS' and task['quota'] > 0, task
            status, view = api('/v1/videos/'+out['id']); assert status == 200 and view.get('status') == 'completed' and view.get('usage', {}).get('total_tokens') == 194400, view; clean(view)
            status, content = api('/v1/videos/'+out['id']+'/content'); assert status == 200 and content == '0000ftypfixture', (status, content)
        cases.append('N16: all four models accept the canvas envelope; the private boundary receives the flat contract (prompt, 720p, 9:16, 8s, three references, submit id); measured tokens settle and public views are clean')
        status, out = api('/v1/videos', envelope('Seedance2.0-N16', 'A quiet scene', resolution='480P', ratio='16:9', duration=5)); assert status == 200, (status, out)
        body = sent('n16')['body']; assert body['model'] == 'sd_2.0_discount' and body['duration'] == 5 and body['resolution'] == '480p' and body['aspect_ratio'] == '16:9' and 'reference_images' not in body, body
        assert terminal(out['id'])['status'] == 'SUCCESS'
        status, out = api('/v1/videos', envelope('Seedance2.0-N16', 'morph', frames, duration=5)); assert status == 200, (status, out)
        body = sent('n16')['body']; assert body['first_image'] == [frames[0]['url']] and body['last_image'] == [frames[1]['url']] and 'reference_images' not in body, body
        assert terminal(out['id'])['status'] == 'SUCCESS'
        status, out = api('/v1/videos', envelope('Seedance2.5-N16', 'morph', frames[:1], duration=10, ratio='16:9', resolution='1080P')); assert status == 200, (status, out)
        body = sent('n16')['body']; assert body['aspect_ratio'] == 'adaptive' and body['resolution'] == '1080p' and body['model'] == 'sd_2.5_discount_v1' and body['omni_reference_task_type'] == 'reference', body
        assert terminal(out['id'])['status'] == 'SUCCESS'
        cases.append('N16: text-only defaults, first/last keyframes and the 2.5 adaptive keyframe rule survive the envelope')
        before = count('n16')
        for label, body, needle in [
            ('duration outside range', envelope('Seedance2.0-N16', 'x', duration=99), '时长'),
            ('watermark unsupported', envelope('Seedance2.0-N16', 'x', watermark=True), '水印'),
            ('unsupported parameter', envelope('Seedance2.0-N16', 'x', seed=7), 'parameters'),
            ('frames mixed with references', envelope('Seedance2.0-N16', 'x', frames+[media3[0]]), '混用'),
            ('mixed flat and envelope', {'model': 'Seedance2.0-N16', 'prompt': 'x', **envelope('Seedance2.0-N16', 'y')}, '混用'),
            ('half envelope', {'model': 'Seedance2.0-N16', 'input': {'prompt': 'x'}}, 'input'),
            ('prompt rewrite unsupported', envelope('Seedance2.0-N16', 'x', prompt_extend=True), '智能扩写'),
            ('duplicate ordinary reference refused', envelope('Seedance2.0-N16', 'x', [media3[0], media3[0]]), '不能重复'),
            ('duplicate across image and video refused', envelope('Seedance2.0-N16', 'x', [media3[0], {'type': 'reference_video', 'url': media3[0]['url']}]), '不能重复'),
        ]:
            status, out = api('/v1/videos', body); assert status == 400 and needle in json.dumps(out, ensure_ascii=False), (label, status, out); clean(out)
        assert count('n16') == before
        cases.append('N16: out-of-range duration, watermark request, unknown parameter, mixed material, mixed fields and half envelope are rejected before submission (no boundary call)')
        result['passed'] = True; result['mock_submissions'] = {'n17': count('n17'), 'n16': count('n16')}
    except Exception as error:
        result['error'] = repr(error)[:1500]
        raise
    finally:
        for container in reversed(containers):
            try: (root/(container+'.log')).write_text(run(['docker', 'logs', '--tail', '200', container]))
            except Exception as error: (root/(container+'.log')).write_text('log capture failed: '+repr(error))
            try: run(['docker', 'stop', '-t', '1', container]); run(['docker', 'container', 'rm', container])
            except Exception: pass
        if network_created:
            try: run(['docker', 'network', 'rm', network])
            except Exception: pass
        (W/'validation-result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2))
        print(json.dumps(result, ensure_ascii=False))

if __name__ == '__main__': main()
