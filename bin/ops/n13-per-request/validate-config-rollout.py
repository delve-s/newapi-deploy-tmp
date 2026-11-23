"""Replay the complete configuration writer on isolated real schemas and scrubbed fixture rows."""
import contextlib,importlib.util,io,json,pathlib,secrets,subprocess,time

P=pathlib.Path(__file__).parent
spec=importlib.util.spec_from_file_location('rollout',P/'rollout-per-request.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
original_dbargs=m.dbargs
original_inspect=m.inspect
baseline={n:original_inspect(n)['State']['StartedAt'] for n in ['new-api','mycanvas-backend-1','postgres','mycanvas-postgres-1']}
name='n13-config-fixture-'+secrets.token_hex(5)
created=False

def run(args,**kw):
 p=subprocess.run(args,capture_output=True,text=True,timeout=50,**kw)
 if p.returncode:raise RuntimeError(p.stderr[:500])
 return p.stdout

def fixture_args(canvas=False):
 return ['docker','exec','-i',name,'psql','-U','fixture','-d','canvas' if canvas else 'gateway','-XqAt','-v','ON_ERROR_STOP=1']

def insert_rows(table,rows,canvas=False):
 if not rows:return
 payload=json.dumps(rows,ensure_ascii=False,separators=(',',':'))
 sql='INSERT INTO '+table+' SELECT * FROM json_populate_recordset(NULL::'+table+','+m.lit(payload)+'::json);'
 run(fixture_args(canvas),input=sql)

try:
 run(['docker','run','-d','--name',name,'--network','none','--memory','384m','--cpus','0.5','--tmpfs','/var/lib/postgresql/data:rw,nosuid,size=220m',
      '-e','POSTGRES_USER=fixture','-e','POSTGRES_DB=gateway','-e','POSTGRES_PASSWORD=fixture-only','postgres:17-alpine']);created=True
 for _ in range(50):
  q=subprocess.run(fixture_args(),input='select 1;',capture_output=True,text=True)
  if q.returncode==0:break
  time.sleep(.3)
 else:raise RuntimeError('fixture readiness timeout')
 run(fixture_args(),input='CREATE DATABASE canvas;')
 for canvas,tables in [(False,['channels','abilities','models','options','tasks','task_plugins','system_tasks']),
                       (True,['channel_models','channel_model_price_tiers','model_channels','channel_protocol_selections'])]:
  args=original_dbargs(canvas)
  dump=['docker','exec',args[3],'pg_dump','-U',args[8],'-d',args[10],'--schema-only','--no-owner','--no-privileges']
  for table in tables:dump.extend(['--table=public.'+table])
  schema=run(dump)
  run(fixture_args(canvas),input=schema)
  for table in tables:
   if table in ['tasks','system_tasks','channel_protocol_selections']:continue
   predicate=" where id=57" if table=='channels' else " where channel_id=57" if table=='abilities' else " where key='n13-video'" if table=='task_plugins' else " where key in ('billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr')" if table=='options' else " where id='CHANNEL_000043'" if table=='model_channels' else ''
   rows=m.read("select coalesce(json_agg(t),'[]') from "+table+' t'+predicate,canvas)
   for row in rows:
    for key in ['key','api_key','secret_key','password','headers_json','param_override','header_override']:
     if key in row and table not in ['options','task_plugins']:row[key]='fixture-only' if key in ['key','api_key','secret_key'] else ''
    if table in ['channels','model_channels']:row['base_url']='https://fixture.example.invalid'
   insert_rows(table,rows,canvas)
  # The fixture's serial sequence must exceed imported ids.
  if not canvas:
   run(fixture_args(),input="SELECT setval(pg_get_serial_sequence('channels','id'),1000);SELECT setval(pg_get_serial_sequence('models','id'),coalesce((select max(id) from models),1));SELECT setval(pg_get_serial_sequence('task_plugins','id'),coalesce((select max(id) from task_plugins),1));")
 m.dbargs=fixture_args
 candidate=m.inspect('newapi-local:n13-request-privacy-20261123')['Id']
 live=original_inspect('new-api');live['Image']=candidate
 m.inspect=lambda _:live
 m.sync=lambda _:[]
 m.verify_public=lambda *_:{'isolated_sql_only':True}
 with contextlib.redirect_stdout(io.StringIO()):m.main()
 result=json.loads((P/'rollout-result.json').read_text());backup=pathlib.Path(result['backup'])
 after=m.snap();canvas=m.canvas_snap()
 assert len([x for x in after['models'] if x['model_name'] in m.ALIASES])==8
 added=[x for x in canvas['models'] if x['id'] in result['canvas_model_ids']]
 tiers=[x for x in canvas['tiers'] if x['id'] in result['canvas_tier_ids']]
 assert len(added)==8 and len(tiers)==17
 for item in m.CATALOG:
  model=next(x for x in added if x['provider_model_key']==item['alias'])
  assert model['protocol']=='n14-video' and model['price_currency']=='credits' and model['price_configured']
  for resolution,price in item['price'].items():
   tier=next(t for t in tiers if t['channel_model_id']==model['id'] and t['resolution']==resolution)
   assert json.loads(tier['selector_json'])=={'vquality':'2160p' if resolution=='4k' else resolution}
   assert tier['unit_price_microcredits']==int(m.decimal.Decimal(price)*1000000)
 with contextlib.redirect_stdout(io.StringIO()):m.rollback(backup)
 recovered=m.snap();rc=m.canvas_snap()
 assert next(c for c in recovered['existing_channels'] if c['id']==result['channel_id'])['status']==2
 assert all(not x['enabled'] for x in rc['models'] if x['id'] in result['canvas_model_ids'])
 (P/'rollout-result.json').unlink()
 output={'passed':True,'models':8,'price_tiers':17,'apply_and_recovery_on_real_schema':True,'runtime_sync_mocked':True,'public_http_mocked':True,'backup':str(backup),'production_changed':False}
 (P/'config-fixture-result.json').write_text(json.dumps(output,indent=2));print(json.dumps(output))
finally:
 if created:subprocess.run(['docker','rm','-fv',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 assert all(original_inspect(n)['State']['StartedAt']==started for n,started in baseline.items())
