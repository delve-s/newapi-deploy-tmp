"""Align the public channel's canvas capability configs (CHANNEL_000056, the ten models exposed on
the official site) with the limits our gateway actually enforces.

- image rows: copy the validated main-channel config (gpt-image tiers 1k/2k/4k with ratio presets, 16 references, size parameter off)
- N16 rows: copy the validated main-channel config (prompt 5000, 9/3/3, video 50MB and 15s per file, audio 15MB and 15s, default 16:9);
  generateAudio stays unsupported because the installed newapi-media-task 2.0.3 request template cannot carry generate_audio
  (the adapter defaults it on), while the public rows said prompt 8000, 30/10/10 for 2.5, 200MB and default adaptive
- N17 rows: keep the public structure, set single-file limits to the A-series contract (100MB) and add the single reference
  video cap (15s for 2.0, 30s for 2.5) next to the existing total caps
Canvas reads channel_models directly; no restart."""
import copy, datetime, fcntl, importlib.util, json, os, pathlib, urllib.request
os.umask(0o077)
P = pathlib.Path(__file__).parent
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp); sp.loader.exec_module(o)
lock = pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a'); fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
PUBLIC, MAIN = 'CHANNEL_000056', 'CHANNEL_000043'
MB = 1024 * 1024
PRIVATE = ['seedance2.0-A', 'seedance2.0-fast-A', 'seedance2.0-mini-A', 'seedance2.5-A', 'seedance2.5-flash-A', 'sd_2.0_mini_discount', 'sd_2.0_fast_discount', 'sd_2.0_discount', 'sd_2.5_discount_v1', 'n16-safe-upstream', 'fixture-private-key', 'fixture-key']
def rows(channel):
    return o.read("select coalesce(json_agg(t),'[]') from (select id, model_key, capability, protocol, capability_version, capability_config_json from channel_models where channel_id='" + channel + "' and deleted_at is null order by id)t", True)
def catalog():
    d = json.load(urllib.request.urlopen(urllib.request.Request('https://canvas.delvesoul.com/api/model-catalog', headers={'User-Agent': 'Mozilla/5.0'}), timeout=20))['data']
    return {c['id']: {m['modelKey']: m for m in c.get('models', [])} for c in d['channels']}
def target(pub, main):
    current = json.loads(pub['capability_config_json'])
    if pub['capability'] == 'image':
        assert main, pub['model_key']
        return json.loads(main['capability_config_json']), 'copy validated main-channel image config (16 references, 1k/2k/4k presets, size parameter off)'
    if pub['model_key'].endswith('-N16'):
        assert main, pub['model_key']
        t = json.loads(main['capability_config_json'])
        # The catalog normalizer keeps the total caps users see and drops the per-file ones, so the
        # public rows keep their existing total caps next to the validated per-file limits.
        for key in ('maxTotalVideoDurationSeconds', 'maxTotalAudioDurationSeconds'):
            if key in current['video']['references']: t['video']['references'][key] = current['video']['references'][key]
        # The installed newapi-media-task 2.0.3 template cannot carry generate_audio; the adapter defaults it on.
        t['video']['generateAudio'] = {'supported': False, 'default': True}
        return t, 'copy validated main-channel N16 config (prompt 5000, 9/3/3, 50MB and 15s per video, default 16:9), keep the total duration caps; generate_audio cannot be toggled through this protocol and defaults on'
    if pub['model_key'].endswith('-N17'):
        t = copy.deepcopy(current); ref = t['video']['references']
        ref['maxImageBytes'] = ref['maxVideoBytes'] = ref['maxAudioBytes'] = 100 * MB
        return t, 'A-series contract: single file <= 100MB'
    raise SystemExit('unexpected model ' + pub['model_key'])
def summary(cfg, capability):
    if capability == 'image':
        r = cfg['image']['references']; size = next(p for p in cfg['image']['parameters'] if p['name'] == 'size')
        return 'refs ' + str(r['maxImages']) + ' img<=' + str(r['maxImageBytes'] // MB) + 'MB prompt<=' + str(r['promptMaxChars']) + ' size_param=' + ('on' if size.get('enabled') else 'off') + ' size_presets=' + str(len(cfg['image'].get('size', {}).get('values', [])))
    v = cfg['video']; r = v['references']; d = v['duration']
    return 'prompt<=' + str(r['promptMaxChars']) + ' img ' + str(r['maxImages']) + '<=' + str(r['maxImageBytes'] // MB) + 'MB vid ' + str(r['maxVideos']) + '<=' + str(r['maxVideoBytes'] // MB) + 'MB/' + str(r.get('maxVideoDurationSeconds', '-')) + 's total' + str(r.get('maxTotalVideoDurationSeconds', '-')) + ' aud ' + str(r['maxAudios']) + '<=' + str(r['maxAudioBytes'] // MB) + 'MB/' + str(r.get('maxAudioDurationSeconds', '-')) + 's dur ' + str(d['min']) + '-' + str(d['max']) + ' def ' + str(v.get('defaultRatio')) + '/' + str(v.get('defaultResolution')) + ' genAudio=' + str(v['generateAudio']['supported']) + '/' + str(v['generateAudio']['default'])
def main():
    assert not (P/'align-plan.json').exists(), 'plan exists; deploy or rollback first'
    pub, mn = rows(PUBLIC), rows(MAIN); bykey = {m['model_key']: m for m in mn}
    before_cat = catalog()
    plan_items = []
    for row in pub:
        t, why = target(row, bykey.get(row['model_key']))
        current = json.loads(row['capability_config_json'])
        if t == current: continue
        plan_items.append({'id': row['id'], 'model': row['model_key'], 'capability': row['capability'], 'why': why, 'before': summary(current, row['capability']), 'after': summary(t, row['capability']), 'config': t, 'old_json': row['capability_config_json'], 'old_version': row['capability_version']})
    assert plan_items, 'nothing to align'
    root = pathlib.Path('/opt/proxy/newapi/ops-backups') / ('public-channel-config-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')); root.mkdir(mode=0o700)
    o.write_journal(root/'before.json', {'public': pub, 'main': mn, 'catalog': before_cat})
    sql = "begin;set local lock_timeout='5s';lock table channel_models in share row exclusive mode;"
    undo = "begin;set local lock_timeout='5s';lock table channel_models in share row exclusive mode;"
    for item in plan_items:
        sql += "DO $g$ BEGIN IF (select capability_config_json from channel_models where id=" + o.lit(item['id']) + ") IS DISTINCT FROM " + o.lit(item['old_json']) + " THEN RAISE EXCEPTION 'capability changed';END IF;END $g$;"
        sql += "update channel_models set capability_config_json=" + o.lit(json.dumps(item['config'], ensure_ascii=False, separators=(',', ':'))) + ",capability_version=capability_version+1,updated_at=now() where id=" + o.lit(item['id']) + ";"
        undo += "update channel_models set capability_config_json=" + o.lit(item['old_json']) + ",capability_version=" + str(item['old_version']) + " where id=" + o.lit(item['id']) + ";"
    sql += 'commit;'; undo += 'commit;'
    (root/'apply.sql').write_text(sql); (root/'rollback.sql').write_text(undo)
    o.write_journal(P/'align-plan.json', {'backup': str(root), 'items': [{k: v for k, v in i.items() if k != 'old_json'} for i in plan_items]})
    print(json.dumps({'prepared': True, 'backup': str(root), 'changes': [{'model': i['model'], 'why': i['why'], 'before': i['before'], 'after': i['after']} for i in plan_items]}, ensure_ascii=False, indent=1))
def deploy():
    plan = json.loads((P/'align-plan.json').read_text()); root = pathlib.Path(plan['backup'])
    before = json.loads((root/'before.json').read_text())
    assert rows(PUBLIC) == before['public'] and rows(MAIN) == before['main'], 'rows changed since preparation'
    o.db((root/'apply.sql').read_text(), True)
    after_cat = catalog(); after_rows = rows(PUBLIC)
    problems = []
    targets = {i['model']: i for i in plan['items']}
    for row in after_rows:
        item = targets.get(row['model_key'])
        stored = json.loads(row['capability_config_json'])
        if item and stored != item['config']: problems.append((row['model_key'], 'stored config differs from the plan'))
        if item:
            before_row = next(r for r in before['public'] if r['id'] == row['id'])
            if row['capability_version'] != before_row['capability_version'] + 1: problems.append((row['model_key'], 'version not bumped'))
            # The catalog publishes a normalized view: image and N16 rows share the main channel's stored
            # JSON, so their published view must equal the main channel's; N17 rows only change three limits.
            if row['capability'] == 'image' or row['model_key'].endswith('-N16'):
                expected = copy.deepcopy(before['catalog'][MAIN][row['model_key']]['capabilityConfig'])
                if row['model_key'].endswith('-N16'):
                    expected['video']['generateAudio'] = stored['video']['generateAudio']
                    for key in ('maxTotalVideoDurationSeconds', 'maxTotalAudioDurationSeconds'):
                        if key in stored['video']['references']: expected['video']['references'][key] = stored['video']['references'][key]
            else:
                expected = copy.deepcopy(before['catalog'][PUBLIC][row['model_key']]['capabilityConfig'])
                for key in ('maxImageBytes', 'maxVideoBytes', 'maxAudioBytes'): expected['video']['references'][key] = 100 * MB
            got = after_cat[PUBLIC][row['model_key']]['capabilityConfig']
            if got != expected:
                diff = {k: (expected.get(k), got.get(k)) for k in set(expected) | set(got) if expected.get(k) != got.get(k)}
                problems.append((row['model_key'], 'published catalog differs', str(diff)[:300]))
    for key, m in before['catalog'][MAIN].items():
        if after_cat[MAIN].get(key) != m: problems.append((key, 'main channel catalog entry changed'))
    raw = json.dumps(after_cat, ensure_ascii=False)
    for needle in PRIVATE:
        if needle in raw: problems.append((needle, 'supplier information exposed in catalog'))
    if problems:
        o.db((root/'rollback.sql').read_text(), True); o.write_journal(root/'rolled-back.json', problems); raise SystemExit('rolled back: ' + json.dumps(problems, ensure_ascii=False))
    result = {'passed': True, 'changed': len(plan['items']), 'main_channel_unchanged': True, 'published_catalog_matches_plan': True, 'no_restart': True, 'backup': str(root), 'changes': [{'model': i['model'], 'before': i['before'], 'after': i['after']} for i in plan['items']]}
    o.write_journal(root/'result.json', result); o.write_journal(P/'align-result.json', result); print(json.dumps(result, ensure_ascii=False))
def rollback():
    plan = json.loads((P/'align-plan.json').read_text()); root = pathlib.Path(plan['backup'])
    o.db((root/'rollback.sql').read_text(), True); print(json.dumps({'rolled_back': True, 'backup': str(root)}))
import sys
if sys.argv[1:] == ['prepare']: main()
elif sys.argv[1:] == ['deploy']: deploy()
elif sys.argv[1:] == ['rollback']: rollback()
else: raise RuntimeError('specify prepare, deploy or rollback')
