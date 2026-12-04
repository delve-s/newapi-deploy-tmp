"""Mini reference fallback: activate n17-video 1.3.0 and let canvas image nodes select mini again.
No restart and no supplier call: the plugin must pass the isolated mock validation first."""
import copy, datetime, fcntl, hashlib, importlib.util, json, os, pathlib, sys, urllib.request

os.umask(0o077)
P = pathlib.Path(__file__).parent
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp); sp.loader.exec_module(o)
SOURCE = (P/'n17-video.mjs').read_text(encoding='utf-8')
DIGEST = hashlib.sha256(SOURCE.encode('utf-8')).hexdigest()
VERSION = '1.3.0'
OLD_VERSION, OLD_HASH = '1.2.0', 'c076f98c13e627f0203b25110b962b9b538b110583b6ad45bbcedcda0dae5e54'
MINI = 'Seedance2.0-mini-N17'
OLD_LINE = '支持参考图生视频（图片作为参考提交）；暂不支持首帧/首尾帧。'
NEW_LINE = '支持参考图生视频（图片作为参考提交，单张图片自动按参考图处理）；暂不支持首帧/首尾帧。'
OPERATIONS = ['text_to_video', 'image_to_video', 'reference_to_video']
PRIVATE = ['seedance2.0-A', 'seedance2.0-fast-A', 'seedance2.0-mini-A', 'seedance2.5-A', 'seedance2.5-flash-A', 'drama.dafeiyangapi.top', 'hfsyapi', 'fixture-private-key']

def plugins():
    return o.read("select coalesce(json_agg(t),'[]') from (select id,key,version,source_hash,active,enabled from task_plugins where key='n17-video' order by id)t")
def gateway():
    return o.read("select row_to_json(t) from (select id,model_name,status,description from models where model_name='" + MINI + "') t")
def canvas():
    return o.read("select row_to_json(t) from (select id,model_key,provider_model_key,enabled,deleted_at,capability_version,description,capability_config_json from channel_models where provider_model_key='" + MINI + "' and deleted_at is null) t", True)
def snapshot():
    return {'plugins': plugins(), 'gateway': gateway(), 'canvas': canvas()}
def catalog_entry():
    data = json.load(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:6666/api/model-catalog', headers={'User-Agent': 'Mozilla/5.0'}), timeout=25))
    raw = json.dumps(data, ensure_ascii=False)
    for needle in PRIVATE: assert needle not in raw, 'supplier information exposed'
    return raw, next(m for c in data['data']['channels'] for m in c.get('models', []) if m.get('modelKey') == MINI)

def prepare():
    assert not (P/'plan.json').exists(), 'Do not overwrite a prepared plan'
    valid = json.loads((P/'validated.json').read_text())
    assert valid['passed'] and valid['source_hash'] == DIGEST and valid['real_supplier_calls'] == 0, 'Isolated validation missing or stale'
    b = snapshot(); active = [x for x in b['plugins'] if x['active']]
    assert len(active) == 1 and active[0]['version'] == OLD_VERSION and active[0]['source_hash'] == OLD_HASH and active[0]['enabled'], active
    g, c = b['gateway'], b['canvas']
    assert g and g['status'] == 1 and g['description'].count(OLD_LINE) == 1, 'gateway description baseline changed'
    assert c and c['enabled'] and c['description'].count(OLD_LINE) == 1, 'canvas description baseline changed'
    cap = json.loads(c['capability_config_json']); assert cap['video']['operations'] == ['text_to_video', 'reference_to_video'], cap['video']['operations']
    cap['video']['operations'] = OPERATIONS
    g2 = dict(g, description=g['description'].replace(OLD_LINE, NEW_LINE))
    c2 = copy.deepcopy(c); c2['description'] = c['description'].replace(OLD_LINE, NEW_LINE); c2['capability_version'] = int(c['capability_version']) + 1
    c2['capability_config_json'] = json.dumps(cap, ensure_ascii=False, separators=(',', ':'))
    root = pathlib.Path('/opt/proxy/newapi/ops-backups')/('n17-mini-reference-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')); root.mkdir(mode=0o700)
    for name, value in [('before', b), ('gateway-after', g2), ('canvas-after', c2)]: o.write_journal(root/(name+'.json'), value)
    sql = "begin;set local lock_timeout='5s';lock table task_plugins,models in share row exclusive mode;"
    sql += "DO $g$ BEGIN IF NOT EXISTS(select 1 from task_plugins where key='n17-video' and active and version="+o.lit(OLD_VERSION)+" and source_hash="+o.lit(OLD_HASH)+") THEN RAISE EXCEPTION 'Plugin baseline changed';END IF;END $g$;"
    sql += "update task_plugins set active=false where key='n17-video';"
    sql += "insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values ('n17-video',1,"+o.lit(VERSION)+","+o.lit(SOURCE)+","+o.lit(DIGEST)+",'text:N17',true,true,extract(epoch from now())::bigint,'Mini: single start image submitted as a cited reference');"
    sql += "update models set description="+o.lit(g2['description'])+",updated_time=extract(epoch from now())::bigint where id="+str(g['id'])+" and description="+o.lit(g['description'])+";commit;"
    cs = "begin;set local lock_timeout='5s';lock table channel_models in share row exclusive mode;update channel_models set description="+o.lit(c2['description'])+",capability_config_json="+o.lit(c2['capability_config_json'])+",capability_version="+str(c2['capability_version'])+",updated_at=now() where id="+o.lit(c['id'])+" and capability_version="+str(c['capability_version'])+" and description="+o.lit(c['description'])+";commit;"
    undo = "begin;set local lock_timeout='5s';lock table task_plugins,models in share row exclusive mode;update task_plugins set active=true where key='n17-video' and version="+o.lit(OLD_VERSION)+" and source_hash="+o.lit(OLD_HASH)+";update task_plugins set active=false where key='n17-video' and version="+o.lit(VERSION)+";update models set description="+o.lit(g['description'])+",updated_time=extract(epoch from now())::bigint where id="+str(g['id'])+";commit;"
    cu = "begin;set local lock_timeout='5s';lock table channel_models in share row exclusive mode;update channel_models set description="+o.lit(c['description'])+",capability_config_json="+o.lit(c['capability_config_json'])+",capability_version="+str(c['capability_version'])+",updated_at=now() where id="+o.lit(c['id'])+";commit;"
    for name, text in [('apply-gateway.sql', sql), ('apply-canvas.sql', cs), ('rollback-gateway.sql', undo), ('rollback-canvas.sql', cu)]: (root/name).write_text(text)
    plan = {'backup': str(root), 'source_hash': DIGEST, 'version': VERSION, 'old_plugin_id': active[0]['id'], 'model': MINI, 'real_generation_calls': 0}
    o.write_journal(P/'plan.json', plan); print(json.dumps({'prepared': True, **plan}, ensure_ascii=False))

def deploy():
    plan = json.loads((P/'plan.json').read_text()); root = pathlib.Path(plan['backup'])
    valid = json.loads((P/'validated.json').read_text())
    assert valid['passed'] and valid['source_hash'] == DIGEST == plan['source_hash'] and valid['real_supplier_calls'] == 0, 'Isolated validation missing or stale'
    before = json.loads((root/'before.json').read_text()); g2 = json.loads((root/'gateway-after.json').read_text()); c2 = json.loads((root/'canvas-after.json').read_text())
    assert snapshot() == before, 'Configuration changed since preparation'
    o.db((root/'apply-gateway.sql').read_text()); o.sync(['plugins', 'models']); o.db((root/'apply-canvas.sql').read_text(), True)
    after = snapshot(); active = [x for x in after['plugins'] if x['active']]
    assert len(active) == 1 and active[0]['version'] == VERSION and active[0]['source_hash'] == DIGEST and active[0]['enabled'], active
    byid = {x['id']: x for x in after['plugins']}; old = byid[plan['old_plugin_id']]
    assert not old['active'] and old['version'] == OLD_VERSION and old['source_hash'] == OLD_HASH
    assert [x for x in after['plugins'] if x['id'] not in (plan['old_plugin_id'], active[0]['id'])] == [x for x in before['plugins'] if x['id'] != plan['old_plugin_id']]
    assert after['gateway'] == g2 and after['canvas'] == c2, 'Post state differs from plan'
    raw, entry = catalog_entry()
    assert entry['capabilityConfig']['video']['operations'] == OPERATIONS and NEW_LINE in entry['description'], entry['capabilityConfig']['video']['operations']
    pricing = json.dumps(json.load(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:12211/api/pricing', headers={'User-Agent': 'Mozilla/5.0'}), timeout=25)), ensure_ascii=False)
    for needle in PRIVATE: assert needle not in pricing, 'supplier information exposed in pricing'
    assert pricing.count(NEW_LINE) == 1 and OLD_LINE not in pricing, 'gateway description not published'
    result = {'passed': True, 'plugin_version': VERSION, 'source_hash': DIGEST, 'model': MINI, 'operations': OPERATIONS, 'description_line': NEW_LINE, 'isolated_cases': len(valid['cases']), 'real_generation_calls': 0, 'no_restart': True, 'backup': str(root)}
    o.write_journal(P/'result.json', result); o.write_journal(root/'result.json', result); print(json.dumps(result, ensure_ascii=False))

def rollback():
    plan = json.loads((P/'plan.json').read_text()); root = pathlib.Path(plan['backup'])
    o.db((root/'rollback-gateway.sql').read_text()); o.sync(['plugins', 'models']); o.db((root/'rollback-canvas.sql').read_text(), True)
    print(json.dumps({'rolled_back': True, 'backup': str(root)}, ensure_ascii=False))

lock = pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
if sys.argv[1:] == ['prepare']: prepare()
elif sys.argv[1:] == ['deploy']: deploy()
elif sys.argv[1:] == ['rollback']: rollback()
else: raise RuntimeError('Specify prepare, deploy or rollback')
