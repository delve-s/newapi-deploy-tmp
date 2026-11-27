"""Stage a disabled N16 catalogue on this deployment, never activate routing.

Defaults to a read-only preflight. --apply backs up before a guarded transaction.
Uses the existing deployment's private DB helper without exposing credentials.
This is a PostgreSQL operations script, not a product migration.
"""
import argparse
import hashlib
import importlib.util
import json
import os
import pathlib
import secrets
import urllib.request


KEYS = ['billing_setting.billing_mode', 'billing_setting.billing_expr',
        'billing_setting.plugin_billing_expr']


def snapshot(ops):
    return ops.read("""select json_build_object(
      'channels',(select coalesce(json_agg(to_jsonb(c)-array['used_quota','response_time','test_time','balance','balance_updated_time'] order by id),'[]') from channels c),
      'plugins',(select coalesce(json_agg(p order by id),'[]') from task_plugins p),
      'options',(select json_agg(o order by key) from options o where key in
        ('billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr','GroupRatio','UserUsableGroups')),
      'models',(select coalesce(json_agg(m order by id),'[]') from models m),
      'abilities',(select coalesce(json_agg(a order by channel_id,model,"group"),'[]') from abilities a))""")


def build_sql(ops, before, catalogue, source, marker):
    aliases = [m['model'] for m in catalogue['models']]
    assert len(aliases) == len(set(aliases)) == 4
    assert not any('N16' in c['name'] for c in before['channels']), 'N16 channel already exists'
    assert not any(p['key'] == 'n16-video' for p in before['plugins']), 'N16 plugin already exists'
    assert not set(aliases) & {m['model_name'] for m in before['models']}
    values = {o['key']: o['value'] for o in before['options']}
    assert set(KEYS) <= values.keys()
    assert json.loads(values['GroupRatio'])['video_stable'] == 1
    assert 'video_stable' in json.loads(values['UserUsableGroups'])
    quote = ops.lit
    sql = "BEGIN;SET LOCAL lock_timeout='5s';LOCK TABLE channels,abilities,models,options,task_plugins IN SHARE ROW EXCLUSIVE MODE;"
    sql += "DO $g$ BEGIN IF EXISTS(select 1 from channels where name like '%N16%') OR EXISTS(select 1 from task_plugins where key='n16-video') THEN RAISE EXCEPTION 'N16 draft exists';END IF;END $g$;"
    for key, value in values.items():
        sql += "DO $g$ BEGIN IF NOT EXISTS(select 1 from options where key=" + quote(key) + " AND value=" + quote(value) + ") THEN RAISE EXCEPTION 'configuration changed';END IF;END $g$;"
    for alias in aliases:
        sql += "DO $g$ BEGIN IF EXISTS(select 1 from models where model_name=" + quote(alias) + ") OR EXISTS(select 1 from abilities where model=" + quote(alias) + ") THEN RAISE EXCEPTION 'model already exists';END IF;END $g$;"
    source_hash = hashlib.sha256(source.encode()).hexdigest()
    sql += "INSERT INTO task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) VALUES ('n16-video',1,'1.1.0'," + quote(source) + ',' + quote(source_hash) + ",'text:N16',false,false,extract(epoch from now())::bigint," + quote(marker) + ");"
    sql += "INSERT INTO channels(type,key,status,name,created_time,base_url,models,\"group\",model_mapping,setting,settings,channel_info,remark) VALUES (61,'',2,'N16-Seedance视频',extract(epoch from now())::bigint,'http://n16-safe-upstream:8080'," + quote(','.join(aliases)) + ",'video_stable','{}','{\"task_plugin_key\":\"n16-video\"}','{}','{}'," + quote(marker) + ");"
    # No abilities are inserted: neither client routing nor public model listings
    # may advertise a channel without its own credential and real acceptance.
    for key in KEYS:
        updated = json.loads(values[key])
        for model in catalogue['models']:
            name = 'n16-video::' + model['model'] if key.endswith('plugin_billing_expr') else model['model']
            assert name not in updated, 'price override already exists'
            updated[name] = 'tiered_expr' if key.endswith('billing_mode') else model['expression']
        sql += 'UPDATE options SET value=' + ops.jb(updated) + ' WHERE key=' + quote(key) + ';'
    for model in catalogue['models']:
        assert model['groups'] == ['video_stable'] and model['enabled'] is False
        sql += 'INSERT INTO models(model_name,description,icon,tags,vendor_id,endpoints,status,sync_official,created_time,updated_time,name_rule) VALUES (' + ','.join([
            quote(model['model']), quote(model['description']), "'Doubao.Color'", quote(model['tags']), '0',
            quote('{"openai-video":{"path":"/v1/videos","method":"POST"}}'), '1', '0',
            'extract(epoch from now())::bigint', 'extract(epoch from now())::bigint', '0']) + ');'
    sql += 'SELECT json_build_object(\'channel_id\',id) FROM channels WHERE remark=' + quote(marker) + ';COMMIT;'
    return sql


def verify(before, after, catalogue, marker):
    aliases = {m['model'] for m in catalogue['models']}
    channels = [c for c in after['channels'] if c['remark'] == marker]
    assert len(channels) == 1
    channel = channels[0]
    assert channel['key'] == '' and channel['status'] == 2 and channel['group'] == 'video_stable'
    assert channel['type'] == 61 and set(channel['models'].split(',')) == aliases
    assert [c for c in after['channels'] if c['id'] != channel['id']] == before['channels']
    assert after['abilities'] == before['abilities']
    assert [m for m in after['models'] if m['model_name'] not in aliases] == before['models']
    plugins = [p for p in after['plugins'] if p['key'] == 'n16-video']
    assert len(plugins) == 1 and not plugins[0]['active'] and not plugins[0]['enabled']
    assert [p for p in after['plugins'] if p['key'] != 'n16-video'] == before['plugins']
    old_values = {o['key']: o['value'] for o in before['options']}
    for option in after['options']:
        key = option['key']
        if key not in KEYS:
            assert option['value'] == old_values[key]
            continue
        new = json.loads(option['value'])
        for model in catalogue['models']:
            name = 'n16-video::' + model['model'] if key.endswith('plugin_billing_expr') else model['model']
            assert new.pop(name) == ('tiered_expr' if key.endswith('billing_mode') else model['expression'])
        assert new == json.loads(old_values[key])
    return channel['id']


def rollback_sql(ops, before, catalogue, marker):
    quote = ops.lit
    sql = "BEGIN;SET LOCAL lock_timeout='5s';LOCK TABLE channels,abilities,models,options,task_plugins IN SHARE ROW EXCLUSIVE MODE;"
    sql += "DO $g$ BEGIN IF NOT EXISTS(select 1 from channels where remark=" + quote(marker) + " AND status=2 AND key='') OR EXISTS(select 1 from abilities where channel_id in (select id from channels where remark=" + quote(marker) + ")) OR EXISTS(select 1 from task_plugins where key='n16-video' AND (active OR enabled)) THEN RAISE EXCEPTION 'draft activated or edited; stop rollback';END IF;END $g$;"
    for option in before['options']:
        key = option['key']
        if key not in KEYS:
            continue
        expected = json.loads(option['value'])
        for model in catalogue['models']:
            name = 'n16-video::' + model['model'] if key.endswith('plugin_billing_expr') else model['model']
            expected[name] = 'tiered_expr' if key.endswith('billing_mode') else model['expression']
        sql += "DO $g$ BEGIN IF NOT EXISTS(select 1 from options where key=" + quote(key) + ' AND value=' + ops.jb(expected) + ") THEN RAISE EXCEPTION 'price edited; stop rollback';END IF;END $g$;"
        sql += 'UPDATE options SET value=' + quote(option['value']) + ' WHERE key=' + quote(key) + ';'
    for model in catalogue['models']:
        sql += "DO $g$ BEGIN IF NOT EXISTS(select 1 from models where model_name=" + quote(model['model']) + ' AND description=' + quote(model['description']) + ' AND tags=' + quote(model['tags']) + ") THEN RAISE EXCEPTION 'model edited; stop rollback';END IF;END $g$;"
        sql += 'DELETE FROM models WHERE model_name=' + quote(model['model']) + ';'
    sql += "DELETE FROM channels WHERE remark=" + quote(marker) + ";DELETE FROM task_plugins WHERE key='n16-video' AND remark=" + quote(marker) + ';COMMIT;'
    return sql


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('package', type=pathlib.Path)
    parser.add_argument('--helper', default='/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
    parser.add_argument('--backup-root', type=pathlib.Path, default=pathlib.Path('/opt/proxy/newapi/ops-backups'))
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--verify-transaction', action='store_true', help='validate the writes, then ROLLBACK; sequence IDs may advance')
    args = parser.parse_args()
    os.umask(0o077)
    spec = importlib.util.spec_from_file_location('deployment_ops', args.helper)
    ops = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ops)
    source = (args.package / 'n16-video.mjs').read_text()
    catalogue = json.loads((args.package / 'n16-catalog.json').read_text())
    validated = json.loads((args.package / 'validated.json').read_text())
    assert validated['passed'] and validated['real_supplier_calls'] == 0
    assert validated['source_hash'] == hashlib.sha256((args.package / 'n16-video.mjs').read_bytes()).hexdigest()
    assert validated['catalogue_hash'] == hashlib.sha256((args.package / 'n16-catalog.json').read_bytes()).hexdigest()
    assert validated['boundary_hash'] == hashlib.sha256((args.package / 'n16-safe-upstream').read_bytes()).hexdigest()
    assert validated['actual_live_image'] == ops.inspect('new-api')['Image']
    before = snapshot(ops)
    marker = 'N16 disabled draft ' + secrets.token_hex(12)
    sql = build_sql(ops, before, catalogue, source, marker)
    if args.verify_transaction:
        assert not args.apply
        assert sql.endswith(';COMMIT;')
        ops.db(sql.removesuffix('COMMIT;') + 'ROLLBACK;')
        assert snapshot(ops) == before
        print(json.dumps({'transaction_verified': True, 'rolled_back': True, 'models': 4, 'activated': False}))
        return
    if not args.apply:
        print(json.dumps({'preflight': 'passed', 'mode': 'read_only', 'models': 4, 'group': 'video_stable', 'activated': False}))
        return
    root = args.backup_root / marker.replace(' ', '-')
    root.mkdir(mode=0o700)
    ops.write_journal(root / 'before.json', before)
    ops.write_journal(root / 'plan.json', {'marker': marker, 'models': [m['model'] for m in catalogue['models']], 'activated': False})
    (root / 'apply.sql').write_text(sql)
    (root / 'rollback.sql').write_text(rollback_sql(ops, before, catalogue, marker))
    pricing_before = json.load(urllib.request.urlopen('http://127.0.0.1:12211/api/pricing', timeout=20))
    ops.write_journal(root / 'pricing-before.json', pricing_before)
    ops.write_journal(root / 'progress.json', {'phase': 'prepared'})
    try:
        ops.db(sql)
        ops.write_journal(root / 'progress.json', {'phase': 'committed'})
        after = snapshot(ops)
        channel_id = verify(before, after, catalogue, marker)
        pricing_after = json.load(urllib.request.urlopen('http://127.0.0.1:12211/api/pricing', timeout=20))
        # Disabled drafts must leave the entire public pricing response unchanged.
        assert pricing_after == pricing_before, 'public pricing changed'
    except Exception:
        current = snapshot(ops)
        if any(c.get('remark') == marker for c in current['channels']):
            # The guarded rollback refuses to remove anything subsequently activated
            # or edited by an administrator. Keep the backup if manual recovery is needed.
            ops.db((root / 'rollback.sql').read_text())
            assert snapshot(ops) == before
            ops.write_journal(root / 'progress.json', {'phase': 'rolled_back'})
        raise
    result = {'verified': True, 'channel_id': channel_id, 'models': 4, 'group': 'video_stable',
              'activated': False, 'key_present': False, 'existing_configuration_preserved': True,
              'public_pricing_unchanged': True, 'backup': str(root)}
    ops.write_journal(root / 'result.json', result)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
