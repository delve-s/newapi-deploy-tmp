"""Round 2: publish n17-video 1.4.1 and n16-video 1.2.1. The live canvas protocol package
(newapi-media-task-v1 2.0.3) always sends parameters.prompt_extend and may send null flags, cites
references as 参考图1/参考视频1/参考音频1, and reads response.url; the first round rejected the first
and did not translate the second. No restart and no supplier call; both plugins must pass the isolated
mock validation on the production image first."""
import datetime, fcntl, hashlib, importlib.util, json, os, pathlib, sys, urllib.request

os.umask(0o077)
P = pathlib.Path(__file__).parent
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp); sp.loader.exec_module(o)
REMARK = 'Parity fixes: the flat contract refuses prompt_extend=true like the envelope (false stays a no-op) and n16 refuses duplicate ordinary reference URLs like n17 (identical first/last frame stays allowed); accepted request bodies unchanged'
ITEMS = [
    {'key': 'n17-video', 'old': '1.4.1', 'version': '1.4.2', 'file': 'n17-video.mjs', 'live': 'n17-video.live.mjs', 'hash_field': 'n17_source_hash'},
    {'key': 'n16-video', 'old': '1.2.1', 'version': '1.2.2', 'file': 'n16-video.mjs', 'live': 'n16-video.live.mjs', 'hash_field': 'n16_source_hash'},
]
for item in ITEMS:
    item['source'] = (P/item['file']).read_text(encoding='utf-8'); item['digest'] = hashlib.sha256(item['source'].encode()).hexdigest()
    item['live_source'] = (P/item['live']).read_text(encoding='utf-8'); item['live_digest'] = hashlib.sha256(item['live_source'].encode()).hexdigest()
PUBLIC = ['Seedance2.0-N17', 'Seedance2.0-fast-N17', 'Seedance2.0-mini-N17', 'Seedance2.5-N17', 'Seedance2.5-flash-N17',
    'Seedance2.0-mini-N16', 'Seedance2.0-fast-N16', 'Seedance2.0-N16', 'Seedance2.5-N16']
PRIVATE = ['seedance2.0-A', 'seedance2.0-fast-A', 'seedance2.0-mini-A', 'seedance2.5-A', 'seedance2.5-flash-A', 'sd_2.0_mini_discount', 'sd_2.0_fast_discount',
    'sd_2.0_discount', 'sd_2.5_discount_v1', 'n16-safe-upstream']

def plugins():
    keys = ','.join(o.lit(i['key']) for i in ITEMS)
    return o.read("select coalesce(json_agg(t),'[]') from (select id,key,version,source_hash,icon,active,enabled from task_plugins where key in (" + keys + ") order by id)t")

def validated():
    valid = json.loads((P/'validation-result.json').read_text())
    assert valid['passed'] and valid['real_supplier_calls'] == 0 and valid['production_changed'] is False, 'isolated validation missing or failed'
    for item in ITEMS: assert valid[item['hash_field']] == item['digest'], 'isolated validation is stale for ' + item['key']
    return valid

def prepare():
    assert not (P/'plan.json').exists(), 'Do not overwrite a prepared plan'
    valid = validated()
    before = plugins()
    root = pathlib.Path('/opt/proxy/newapi/ops-backups')/('legacy-envelope-r3-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')); root.mkdir(mode=0o700)
    o.write_journal(root/'before.json', before)
    plan_items = []
    for item in ITEMS:
        rows = [x for x in before if x['key'] == item['key']]
        active = [x for x in rows if x['active']]
        assert len(active) == 1 and active[0]['version'] == item['old'] and active[0]['source_hash'] == item['live_digest'] and active[0]['enabled'], (item['key'], active)
        live_row = o.read("select row_to_json(t) from (select source from task_plugins where id=" + str(active[0]['id']) + ")t")
        assert live_row['source'] == item['live_source'], 'live source differs from the exported baseline for ' + item['key']
        assert not [x for x in rows if x['version'] == item['version']], 'target version already exists'
        old_id = active[0]['id']; key = o.lit(item['key'])
        apply = ("begin;set local lock_timeout='5s';lock table task_plugins in share row exclusive mode;"
            "DO $g$ BEGIN IF NOT EXISTS (select 1 from task_plugins where id=" + str(old_id) + " and key=" + key + " and active and enabled and version=" + o.lit(item['old']) + " and source_hash=" + o.lit(item['live_digest']) + ") OR (select count(*) from task_plugins where key=" + key + " and active)<>1 OR EXISTS (select 1 from task_plugins where key=" + key + " and version=" + o.lit(item['version']) + ") THEN RAISE EXCEPTION 'plugin state changed'; END IF; END $g$;"
            "update task_plugins set active=false where id=" + str(old_id) + " and version=" + o.lit(item['old']) + ";"
            "insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values (" + key + ",1," + o.lit(item['version']) + "," + o.lit(item['source']) + "," + o.lit(item['digest']) + "," + o.lit(active[0]['icon'] or '') + ",true,true,extract(epoch from now())::bigint," + o.lit(REMARK) + ");commit;")
        undo = ("begin;set local lock_timeout='5s';lock table task_plugins in share row exclusive mode;"
            "update task_plugins set active=true where id=" + str(old_id) + " and version=" + o.lit(item['old']) + ";"
            "update task_plugins set active=false where key=" + key + " and version=" + o.lit(item['version']) + ";commit;")
        (root/('apply-'+item['key']+'.sql')).write_text(apply)
        (root/('apply-'+item['key']+'.review.sql')).write_text(apply.replace(o.lit(item['source']), '<SOURCE '+item['version']+'>'))
        (root/('rollback-'+item['key']+'.sql')).write_text(undo)
        plan_items.append({'key': item['key'], 'old_id': old_id, 'old_version': item['old'], 'version': item['version'], 'digest': item['digest']})
    plan = {'backup': str(root), 'items': plan_items, 'real_generation_calls': 0}
    o.write_journal(P/'plan.json', plan); print(json.dumps({'prepared': True, **plan}, ensure_ascii=False))

def deploy():
    plan = json.loads((P/'plan.json').read_text()); root = pathlib.Path(plan['backup'])
    valid = validated()
    before = json.loads((root/'before.json').read_text())
    assert plugins() == before, 'Plugin rows changed since preparation'
    for item in plan['items']: o.db((root/('apply-'+item['key']+'.sql')).read_text())
    o.sync(['plugins'])
    after = plugins()
    for item in plan['items']:
        live_digest = next(i['live_digest'] for i in ITEMS if i['key'] == item['key'])
        rows = [x for x in after if x['key'] == item['key']]; active = [x for x in rows if x['active']]
        assert len(active) == 1 and active[0]['version'] == item['version'] and active[0]['source_hash'] == item['digest'] and active[0]['enabled'], (item['key'], active)
        byid = {x['id']: x for x in rows}; old = byid[item['old_id']]
        assert not old['active'] and old['version'] == item['old_version'] and old['source_hash'] == live_digest
        assert [x for x in rows if x['id'] not in (item['old_id'], active[0]['id'])] == [x for x in before if x['key'] == item['key'] and x['id'] != item['old_id']]
    pricing = json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:12211/api/pricing', headers={'User-Agent': 'Mozilla/5.0'}), timeout=25).read())
    names = {m['model_name'] for m in pricing['data']}; raw = json.dumps(pricing, ensure_ascii=False)
    for model in PUBLIC: assert model in names, 'public model missing from pricing: ' + model
    for needle in PRIVATE: assert needle not in raw, 'supplier information exposed in pricing'
    result = {'passed': True, 'items': plan['items'], 'isolated_cases': len(valid['cases']), 'public_models': PUBLIC, 'real_generation_calls': 0, 'no_restart': True, 'backup': str(root)}
    o.write_journal(P/'result.json', result); o.write_journal(root/'result.json', result); print(json.dumps(result, ensure_ascii=False))

def rollback():
    plan = json.loads((P/'plan.json').read_text()); root = pathlib.Path(plan['backup'])
    for item in reversed(plan['items']): o.db((root/('rollback-'+item['key']+'.sql')).read_text())
    o.sync(['plugins'])
    print(json.dumps({'rolled_back': True, 'backup': str(root)}, ensure_ascii=False))

lock = pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
if sys.argv[1:] == ['prepare']: prepare()
elif sys.argv[1:] == ['deploy']: deploy()
elif sys.argv[1:] == ['rollback']: rollback()
else: raise RuntimeError('Specify prepare, deploy or rollback')
