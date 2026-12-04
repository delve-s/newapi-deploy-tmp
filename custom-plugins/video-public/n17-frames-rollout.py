"""Enable first/last frame mode for N17 fast/2.5/flash, send the supplier's adaptive ratio, and correct the catalog.
No restart and no supplier call: the plugin must pass the isolated mock validation before activation."""
import copy, datetime, fcntl, hashlib, importlib.util, json, os, pathlib, sys, urllib.request

os.umask(0o077)
P = pathlib.Path(__file__).parent
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp)
sp.loader.exec_module(o)
SOURCE = (P/'n17-video.mjs').read_text(encoding='utf-8')
DIGEST = hashlib.sha256(SOURCE.encode('utf-8')).hexdigest()
VERSION = '1.2.0'
OLD_VERSION, OLD_HASH = '1.1.0', 'd50d8becd23c69fb5569252dbab2e6aca6f2083bd0a8e35877106f7940444e75'
NAMES = ['Seedance2.0-N17', 'Seedance2.0-fast-N17', 'Seedance2.0-mini-N17', 'Seedance2.5-N17', 'Seedance2.5-flash-N17']
MINI = 'Seedance2.0-mini-N17'
FRAME = [n for n in NAMES if n != MINI]
PAIR_LINE = '首尾帧须成对提交、比例选Auto，且不能混用普通参考素材。'
MINI_LINE = '不支持首帧/首尾帧，图片请用参考图方式提交（参考生视频）。'
FRAME_LINE = '首帧/首尾帧：可只传首帧，或同时传首帧+尾帧；画幅跟随首帧（自适应），不能混用普通参考素材。'
OPERATIONS = ['text_to_video', 'image_to_video', 'reference_to_video']
PRIVATE = ['seedance2.0-A', 'seedance2.0-fast-A', 'seedance2.0-mini-A', 'seedance2.5-A', 'seedance2.5-flash-A', 'drama.dafeiyangapi.top', 'hfsyapi', 'fixture-private-key']

def plugins():
    return o.read("select coalesce(json_agg(t),'[]') from (select id,key,version,source_hash,active,enabled from task_plugins where key='n17-video' order by id)t")

def gateway_models():
    return o.read("select coalesce(json_agg(t),'[]') from (select id,model_name,status,description from models where model_name in ("+','.join(o.lit(n) for n in NAMES)+") order by id)t")

def canvas_models():
    return o.read("select coalesce(json_agg(t),'[]') from (select id,model_key,provider_model_key,enabled,deleted_at,capability_version,description,capability_config_json from channel_models where provider_model_key in ("+','.join(o.lit(n) for n in NAMES)+") and deleted_at is null order by provider_model_key)t", True)

def snapshot():
    return {'plugins': plugins(), 'gateway_models': gateway_models(), 'canvas_models': canvas_models()}

def frame_description(name, description):
    hits = [line for line in [PAIR_LINE, MINI_LINE] if line in description]
    assert len(hits) == 1, (name, hits)
    if name == MINI:
        assert hits[0] == MINI_LINE, (name, hits)
        return description
    return description.replace(hits[0], FRAME_LINE)

def plan_canvas(rows):
    out = []
    for row in rows:
        new = copy.deepcopy(row); name = new['provider_model_key']
        new['description'] = frame_description(name, new['description'])
        cap = json.loads(new['capability_config_json']); operations = cap['video'].get('operations', [])
        if name == MINI:
            assert 'image_to_video' not in operations, ('mini exposes frame mode', operations)
            continue
        cap['video']['operations'] = OPERATIONS
        new['capability_config_json'] = json.dumps(cap, ensure_ascii=False, separators=(',', ':'))
        new['capability_version'] = int(new['capability_version']) + 1
        out.append(new)
    return out

def plan_gateway(rows):
    out = []
    for row in rows:
        new = dict(row); new['description'] = frame_description(new['model_name'], new['description'])
        if new != row: out.append(new)
    return out

def catalog():
    data = json.load(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:6666/api/model-catalog', headers={'User-Agent': 'Mozilla/5.0'}), timeout=25))
    out = {}
    for channel in data['data']['channels']:
        for model in channel.get('models', []):
            if model.get('modelKey') in NAMES: out[model['modelKey']] = model
    return data, out

def prepare():
    assert not (P/'plan.json').exists(), 'Do not overwrite a prepared plan'
    valid = json.loads((P/'validated.json').read_text())
    assert valid['passed'] and valid['source_hash'] == DIGEST and valid['real_supplier_calls'] == 0, 'Isolated validation missing or stale'
    b = snapshot(); active = [x for x in b['plugins'] if x['active']]
    assert len(active) == 1 and active[0]['version'] == OLD_VERSION and active[0]['source_hash'] == OLD_HASH and active[0]['enabled'], active
    assert {x['provider_model_key'] for x in b['canvas_models']} == set(NAMES) and all(x['enabled'] for x in b['canvas_models'])
    assert {x['model_name'] for x in b['gateway_models']} == set(NAMES) and all(x['status'] == 1 for x in b['gateway_models'])
    canvas_after = plan_canvas(b['canvas_models']); gateway_after = plan_gateway(b['gateway_models'])
    assert len(canvas_after) == len(FRAME) and len(gateway_after) == len(FRAME)
    root = pathlib.Path('/opt/proxy/newapi/ops-backups')/('n17-frames-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')); root.mkdir(mode=0o700)
    for name, value in [('before', b), ('canvas-after', canvas_after), ('gateway-after', gateway_after)]: o.write_journal(root/(name+'.json'), value)
    sql = "begin;set local lock_timeout='5s';lock table task_plugins,models in share row exclusive mode;"
    sql += "DO $g$ BEGIN IF NOT EXISTS(select 1 from task_plugins where key='n17-video' and active and version="+o.lit(OLD_VERSION)+" and source_hash="+o.lit(OLD_HASH)+") THEN RAISE EXCEPTION 'Plugin baseline changed';END IF;END $g$;"
    sql += "update task_plugins set active=false where key='n17-video';"
    sql += "insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values ('n17-video',1,"+o.lit(VERSION)+","+o.lit(SOURCE)+","+o.lit(DIGEST)+",'text:N17',true,true,extract(epoch from now())::bigint,'Frame mode for fast/2.5/flash; adaptive ratio in frame mode');"
    for old in b['gateway_models']:
        new = next((x for x in gateway_after if x['id'] == old['id']), None)
        if new: sql += "update models set description="+o.lit(new['description'])+",updated_time=extract(epoch from now())::bigint where id="+str(old['id'])+" and description="+o.lit(old['description'])+";"
    sql += 'commit;'
    cs = "begin;set local lock_timeout='5s';lock table channel_models in share row exclusive mode;"
    for old in b['canvas_models']:
        new = next((x for x in canvas_after if x['id'] == old['id']), None)
        if new: cs += "update channel_models set capability_config_json="+o.lit(new['capability_config_json'])+",capability_version="+str(new['capability_version'])+",updated_at=now() where id="+o.lit(old['id'])+" and capability_version="+str(old['capability_version'])+";"
    cs += 'commit;'
    undo = "begin;set local lock_timeout='5s';lock table task_plugins,models in share row exclusive mode;"
    undo += "update task_plugins set active=true where key='n17-video' and version="+o.lit(OLD_VERSION)+" and source_hash="+o.lit(OLD_HASH)+";update task_plugins set active=false where key='n17-video' and version="+o.lit(VERSION)+";"
    for old in b['gateway_models']:
        if any(x['id'] == old['id'] for x in gateway_after): undo += "update models set description="+o.lit(old['description'])+",updated_time=extract(epoch from now())::bigint where id="+str(old['id'])+";"
    undo += 'commit;'
    cu = "begin;set local lock_timeout='5s';lock table channel_models in share row exclusive mode;"
    for old in b['canvas_models']:
        if any(x['id'] == old['id'] for x in canvas_after): cu += "update channel_models set capability_config_json="+o.lit(old['capability_config_json'])+",capability_version="+str(old['capability_version'])+",updated_at=now() where id="+o.lit(old['id'])+";"
    cu += 'commit;'
    for name, text in [('apply-gateway.sql', sql), ('apply-canvas.sql', cs), ('rollback-gateway.sql', undo), ('rollback-canvas.sql', cu)]: (root/name).write_text(text)
    plan = {'backup': str(root), 'source_hash': DIGEST, 'version': VERSION, 'old_plugin_id': active[0]['id'], 'frame_models': FRAME, 'mini_model': MINI, 'real_generation_calls': 0}
    o.write_journal(P/'plan.json', plan); print(json.dumps({'prepared': True, **plan}, ensure_ascii=False))

def verify(plan, canvas_after, gateway_after):
    after = snapshot(); active = [x for x in after['plugins'] if x['active']]
    assert len(active) == 1 and active[0]['version'] == VERSION and active[0]['source_hash'] == DIGEST and active[0]['enabled'], active
    byid = {x['id']: x for x in after['plugins']}; old = byid[plan['old_plugin_id']]
    assert not old['active'] and old['version'] == OLD_VERSION and old['source_hash'] == OLD_HASH
    assert [x for x in after['plugins'] if x['id'] not in (plan['old_plugin_id'], active[0]['id'])] == [x for x in json.loads((pathlib.Path(plan['backup'])/'before.json').read_text())['plugins'] if x['id'] != plan['old_plugin_id']]
    live_canvas = {x['id']: x for x in after['canvas_models']}; live_gateway = {x['id']: x for x in after['gateway_models']}
    for new in canvas_after: assert live_canvas[new['id']] == new, ('canvas', new['provider_model_key'])
    for new in gateway_after: assert live_gateway[new['id']] == new, ('gateway', new['model_name'])
    data, entries = catalog(); raw = json.dumps(data, ensure_ascii=False)
    for needle in PRIVATE: assert needle not in raw, 'supplier information exposed'
    for name in NAMES:
        entry = entries[name]; operations = entry['capabilityConfig']['video']['operations']; description = entry['description']
        if name == MINI:
            assert 'image_to_video' not in operations and MINI_LINE in description, name
        else:
            assert operations == OPERATIONS and FRAME_LINE in description and PAIR_LINE not in description and MINI_LINE not in description, name
    pricing = json.dumps(json.load(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:12211/api/pricing', headers={'User-Agent': 'Mozilla/5.0'}), timeout=25)), ensure_ascii=False)
    for needle in PRIVATE: assert needle not in pricing, 'supplier information exposed in pricing'
    assert FRAME_LINE in pricing and PAIR_LINE not in pricing and pricing.count(MINI_LINE) == 1, 'gateway description not published'
    return {'catalog_operations': {n: entries[n]['capabilityConfig']['video']['operations'] for n in NAMES}, 'catalog_private': False}

def deploy():
    plan = json.loads((P/'plan.json').read_text()); root = pathlib.Path(plan['backup'])
    valid = json.loads((P/'validated.json').read_text())
    assert valid['passed'] and valid['source_hash'] == DIGEST == plan['source_hash'] and valid['real_supplier_calls'] == 0, 'Isolated validation missing or stale'
    before = json.loads((root/'before.json').read_text()); canvas_after = json.loads((root/'canvas-after.json').read_text()); gateway_after = json.loads((root/'gateway-after.json').read_text())
    assert snapshot() == before, 'Configuration changed since preparation'
    inflight = o.read("select count(*) from tasks where channel_id=64 and status not in ('SUCCESS','FAILURE')")
    # Query, download and usage paths are unchanged, so accepted tasks finish under either plugin version.
    o.write_journal(root/'progress.json', {'stage': 'activating-plugin-and-descriptions', 'inflight_n17_tasks': inflight})
    o.db((root/'apply-gateway.sql').read_text()); o.sync(['plugins', 'models'])
    o.write_journal(root/'progress.json', {'stage': 'restoring-canvas-frame-operation'})
    o.db((root/'apply-canvas.sql').read_text(), True)
    o.write_journal(root/'progress.json', {'stage': 'verifying'})
    checked = verify(plan, canvas_after, gateway_after)
    result = {'passed': True, 'plugin_version': VERSION, 'source_hash': DIGEST, 'frame_models': FRAME, 'mini_without_frames': MINI, 'frame_ratio': 'adaptive', 'isolated_cases': len(valid['cases']), 'real_generation_calls': 0, 'no_restart': True, 'inflight_n17_tasks_at_switch': inflight, 'backup': str(root), **checked}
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