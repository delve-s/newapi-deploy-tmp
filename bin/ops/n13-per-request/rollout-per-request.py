"""Guarded configuration rollout. No gateway binary, schema, or existing price changes."""
import datetime, decimal, hashlib, json, os, pathlib, secrets, subprocess, sys, time, urllib.parse, urllib.request

os.umask(0o077)
PACKAGE=pathlib.Path(__file__).parent
CATALOG=json.loads((PACKAGE/'per-request-catalog.json').read_text())
SOURCE=(PACKAGE/'n13-video.mjs').read_bytes()
HASH=hashlib.sha256(SOURCE).hexdigest()
ALIASES=[r['alias'] for r in CATALOG]
KEYS=['billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr']
def run(args,**kwargs):
    r=subprocess.run(args,capture_output=True,text=True,timeout=30,**kwargs)
    if r.returncode:raise RuntimeError('command failed: '+args[0]+': '+r.stderr[:350])
    return r.stdout
def inspect(name):return json.loads(run(['docker','inspect',name]))[0]
def env(name):return dict(v.split('=',1) for v in inspect(name)['Config']['Env'] if '=' in v)
def dbargs(canvas=False):
    container='mycanvas-postgres-1' if canvas else 'postgres';p=env(container)
    name=p.get('POSTGRES_DB',p.get('POSTGRES_USER','postgres')) if canvas else urllib.parse.urlparse(env('new-api')['SQL_DSN']).path.lstrip('/')
    return ['docker','exec','-i',container,'psql','-X','-q','-U',p.get('POSTGRES_USER','postgres'),'-d',name,'-At','-v','ON_ERROR_STOP=1']
def db(sql,canvas=False):
    text=run(dbargs(canvas),input=sql)
    decoder=json.JSONDecoder(); rows=[]; text=text.strip()
    while text:
        value,end=decoder.raw_decode(text);rows.append(value);text=text[end:].lstrip()
    return rows
def read(sql,canvas=False):return db('BEGIN READ ONLY;'+sql+';COMMIT;',canvas)[0]
def lit(value):return "convert_from(decode('"+str(value).encode().hex()+"','hex'),'UTF8')"
def jb(value):return lit(json.dumps(value,ensure_ascii=False,separators=(',',':')))
def digest(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def write_journal(path,value):
    """Persist recovery intent before a database write, without truncating the old record."""
    temporary=path.with_name(path.name+'.'+secrets.token_hex(8)+'.tmp')
    try:
        with temporary.open('x',encoding='utf-8',newline='\n') as target:
            json.dump(value,target,ensure_ascii=False,indent=2)
            target.flush();os.fsync(target.fileno())
        os.replace(temporary,path)
        if os.name!='nt':
            directory=os.open(str(path.parent),os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(directory)
            finally:os.close(directory)
    finally:
        temporary.unlink(missing_ok=True)
def snap():
    return read("""select json_build_object(
     'channel',(select row_to_json(c) from channels c where id=57),
     'plugins',(select coalesce(json_agg(p order by id),'[]') from task_plugins p where key='n13-video'),
     'options',(select coalesce(json_agg(o order by key),'[]') from options o where key in ('billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr')),
     'models',(select coalesce(json_agg(m order by id),'[]') from models m),
     'inflight',(select count(*) from tasks where platform='n13-video' and status not in ('SUCCESS','FAILURE')),
     'existing_channels',(select json_agg(to_jsonb(c)-array['used_quota','response_time','test_time','balance','balance_updated_time'] order by id) from channels c),
     'abilities',(select coalesce(json_agg(a order by channel_id,model,\"group\"),'[]') from abilities a))""")
def canvas_snap():
    return read("""select json_build_object('models',(select json_agg(m order by id) from channel_models m),
    'tiers',(select json_agg(t order by id) from channel_model_price_tiers t),
    'parent',(select row_to_json(t) from (select id,models_json,updated_at from model_channels where id='CHANNEL_000043')t),
    'selections',(select coalesce(json_agg(t),'[]') from channel_protocol_selections t where channel_model_id in (select id from channel_models where provider_model_key like '%N13%')),
    'sequence',(select coalesce(json_agg(t),'[]') from (select table_name,column_name,column_default from information_schema.columns where table_name in ('channel_models','channel_model_price_tiers') and column_name='id')t))""",True)
def sync(topics):
    statements=[]
    for topic in topics:
        statements.append("insert into system_tasks(task_id,type,status,payload,state,result,error,locked_by,created_at,updated_at) values ("+lit('systask_'+secrets.token_hex(16))+','+lit('sync_'+topic)+",'pending','{\"node\":\"n13-request-rollout\"}','','','','',extract(epoch from now())::bigint,extract(epoch from now())::bigint) returning json_build_object('id',id,'topic',type)")
    rows=db('BEGIN;'+(';'.join(statements))+';COMMIT;')
    deadline=time.monotonic()+55
    ids=','.join(str(x['id']) for x in rows)
    while time.monotonic()<deadline:
        state=read("select coalesce(json_agg(t),'[]') from (select id,type,status,error,state from system_tasks where id in ("+ids+"))t")
        if len(state)==len(rows) and all(x['status']=='succeeded' for x in state):return state
        if any(x['status']=='failed' or x['error'] for x in state):raise RuntimeError('runtime sync failed; see backup')
        time.sleep(2)
    raise RuntimeError('runtime sync timed out')
def verify_public(before,expected):
    d=json.load(urllib.request.urlopen('http://127.0.0.1:12211/api/pricing'))
    rows={m['model_name']:m for m in d['data']}
    for item in CATALOG:
        assert item['alias'] in rows,'new alias missing from pricing'
        m=rows[item['alias']]
        assert set(m['enable_groups'])=={'default','video_value'},m['enable_groups']
        assert m['billing_expr']==item['expression']
        assert m['billing_usage_schema']['requests']['unit']=='count'
        assert m['description']==item['description']
        for r in m['billing_usage_schema']['resolution']['enum']:assert r in item['spec']['resolutions']
    previous={m['model_name']:m for m in before['data']}
    assert set(rows)-set(previous)==set(ALIASES),'unexpected catalog change'
    for k,v in previous.items():
        # Metadata wording for N13's numeric billing field is corrected; amounts and bindings stay unchanged.
        now=rows[k]
        for field in ['billing_expr','billing_mode','enable_groups','description','supported_endpoint_types']:
            assert (sorted(now.get(field,[]))==sorted(v.get(field,[])) if field=='enable_groups' else now.get(field)==v.get(field)),(k,field)
    body=json.dumps(d,ensure_ascii=False)
    for item in CATALOG:assert item['target'] not in body,'supplier model leaked in pricing'
    assert 'xdfd22.top' not in body and 'admin-aigc.fzyinghe.com' not in body
    return {'catalog_count':len(rows),'added':len(ALIASES),'existing_prices_and_metadata_preserved':True,'new_model_names_and_descriptions_private':True}
def main():
    valid=json.loads((PACKAGE/'validated.json').read_text())
    live=inspect('new-api');assert valid['passed'] and valid['real_supplier_calls']==0 and valid['source_hash']==HASH and valid['image_id']==live['Image']
    before=snap();canvas=canvas_snap();active=[p for p in before['plugins'] if p['active']]
    assert len(active)==1 and active[0]['version']=='1.1.1' and active[0]['source_hash']=='5a80412da8f17d26a76822ba0594ae5f461a266e6e1d0a062d780b57cf45359d'
    assert before['inflight']==0 and before['channel']['status']==1
    assert not set(ALIASES)&{m['model_name'] for m in before['models']}
    assert not set(ALIASES)&{m['provider_model_key'] for m in canvas['models']}
    root=pathlib.Path('/opt/proxy/newapi/ops-backups')/('n13-request-rollout-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+secrets.token_hex(4))
    root.mkdir(mode=0o700)
    globals()['ACTIVE_ROLLOUT_ROOT']=str(root)
    for name,value in [('before-newapi',before),('before-canvas',canvas),('catalog',CATALOG),('validation',valid)]:
        write_journal(root/(name+'.json'),value)
    (root/'candidate.mjs').write_bytes(SOURCE)
    pricing_before=json.load(urllib.request.urlopen('http://127.0.0.1:12211/api/pricing'))
    (root/'pricing-before.json').write_text(json.dumps(pricing_before,ensure_ascii=False))
    # Only reserve a sequence number here. No channel/model/price write precedes
    # the durable plan, so a lost COMMIT response never loses recovery identity.
    planned_channel=db("select json_build_object('id',nextval(pg_get_serial_sequence('channels','id')))")[0]['id']
    plan={'version':1,'channel_id':planned_channel,'channel_marker':'N13 rollout '+root.name,
          'source_hash':HASH,'canvas_channel_id':'CHANNEL_000043','canvas_models':[
              {'id':'MODEL_N13_'+secrets.token_hex(10),'alias':item['alias'],
               'tiers':[{'id':'PTIER_N13_'+secrets.token_hex(10),'resolution':resolution} for resolution in item['price']]}
              for item in CATALOG]}
    write_journal(root/'recovery-plan.json',plan)
    # Optimistic checks are repeated inside each transaction. No existing model, price or mapping is overwritten.
    guard="DO $guard$ BEGIN IF EXISTS(select 1 from tasks where platform='n13-video' and status not in ('SUCCESS','FAILURE')) OR NOT EXISTS(select 1 from task_plugins where id="+str(active[0]['id'])+" and active=true and source_hash='"+active[0]['source_hash']+"') THEN RAISE EXCEPTION 'N13 baseline changed'; END IF; END $guard$;"
    plugin_sql="BEGIN;SET LOCAL lock_timeout='5s';LOCK TABLE task_plugins IN SHARE ROW EXCLUSIVE MODE;"+guard+"insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values ('n13-video',1,'1.2.0',"+lit(SOURCE.decode())+","+lit(HASH)+",'text:N13',true,false,extract(epoch from now())::bigint,'Add fixed-request video aliases; retain legacy per-second routing');update task_plugins set active=false where key='n13-video' and active=true;update task_plugins set active=true where key='n13-video' and version='1.2.0' and source_hash="+lit(HASH)+";COMMIT;"
    (root/'plugin-apply.sql').write_text(plugin_sql)
    write_journal(root/'progress.json',{'backup':str(root),'stage':'prepared'})
    db(plugin_sql);plugin_sync=sync(['plugins'])
    progress={'backup':str(root),'plugin_hash':HASH,'plugin_sync':plugin_sync,'stage':'plugin_loaded'}
    write_journal(root/'progress.json',progress)
    # Create a separate sibling channel: old N13 aliases keep their original group assignment and key.
    sql="BEGIN;SET LOCAL lock_timeout='5s';LOCK TABLE channels,abilities,models,options IN SHARE ROW EXCLUSIVE MODE;"
    sql+="DO $g$ BEGIN IF (select models from channels where id=57)<>"+lit(before['channel']['models'])+" OR (select coalesce(model_mapping,'') from channels where id=57)<>"+lit(before['channel']['model_mapping'])+" THEN RAISE EXCEPTION 'N13 channel changed'; END IF; END $g$;"
    for name in ALIASES:sql+="DO $g$ BEGIN IF EXISTS(select 1 from models where model_name="+lit(name)+") THEN RAISE EXCEPTION 'alias exists';END IF;END $g$;"
    sql+="CREATE TEMP TABLE new_n13_channel AS SELECT * FROM channels WHERE id=57;"
    sql+="UPDATE new_n13_channel SET id="+str(planned_channel)+",name='N13-视频按次',models="+lit(','.join(ALIASES))+",model_mapping="+jb({r['alias']:r['target'] for r in CATALOG})+",\"group\"='default,video_value',used_quota=0,created_time=extract(epoch from now())::bigint,test_time=0,response_time=0,remark="+lit(plan['channel_marker'])+";"
    sql+="INSERT INTO channels SELECT * FROM new_n13_channel;"
    for name in ALIASES:
        for group in ['default','video_value']:
            sql+="INSERT INTO abilities(\"group\",model,channel_id,enabled,priority,weight,tag) SELECT "+lit(group)+','+lit(name)+",id,true,priority,weight,tag FROM new_n13_channel;"
    optionmap={o['key']:json.loads(o['value']) for o in before['options']}
    for key in KEYS:
        old=next(o['value'] for o in before['options'] if o['key']==key)
        updated=dict(optionmap[key])
        for item in CATALOG:
            k='n13-video::'+item['alias'] if key.endswith('plugin_billing_expr') else item['alias']
            assert k not in updated
            updated[k]='tiered_expr' if key.endswith('billing_mode') else item['expression']
        sql+="DO $g$ BEGIN IF (select value from options where key="+lit(key)+")<>"+lit(old)+" THEN RAISE EXCEPTION 'pricing changed'; END IF;END $g$;"
        sql+="UPDATE options SET value="+jb(updated)+" WHERE key="+lit(key)+";"
    for item in CATALOG:
        tags='视频,N13,按次计费,'+('sd2.5' if '2.5' in item['alias'] else 'sd2.0')
        sql+="INSERT INTO models(model_name,description,icon,tags,vendor_id,endpoints,status,sync_official,created_time,updated_time,name_rule) VALUES ("+lit(item['alias'])+','+lit(item['description'])+",'Doubao.Color',"+lit(tags)+",0,'{\"openai-video\":{\"path\":\"/v1/videos\",\"method\":\"POST\"}}',1,0,extract(epoch from now())::bigint,extract(epoch from now())::bigint,0);"
    sql+="SELECT json_build_object('new_channel_id',id) FROM new_n13_channel;COMMIT;"
    (root/'newapi-apply.sql').write_text(sql)
    channel=db(sql)[0]['new_channel_id'];progress.update(stage='newapi_configured',channel_id=channel)
    assert channel==planned_channel,'committed channel differs from recovery plan'
    write_journal(root/'progress.json',progress)
    newapi_sync=sync(['options','channels','models'])
    public=verify_public(pricing_before,CATALOG)
    progress.update(stage='newapi_verified',public=public,newapi_sync=newapi_sync);write_journal(root/'progress.json',progress)
    # Clone only the existing N13 canvas configuration shape; all new identities and amounts are explicit.
    template=next(m for m in canvas['models'] if m['provider_model_key']=='Seedance2.0-mini-720p-N13')
    tier_template=next(t for t in canvas['tiers'] if t['channel_model_id']==template['id'])
    parent=canvas['parent'];cs="BEGIN;SET LOCAL lock_timeout='5s';LOCK TABLE channel_models,channel_model_price_tiers,model_channels IN SHARE ROW EXCLUSIVE MODE;"
    cs+="DO $g$ BEGIN IF (select models_json from model_channels where id='CHANNEL_000043')<>"+lit(parent['models_json'])+" THEN RAISE EXCEPTION 'canvas catalog changed';END IF;END $g$;"
    new_ids=[];new_tier_ids=[]
    for i,item in enumerate(CATALOG):
        spec=item['spec'];owned=plan['canvas_models'][i];mid=owned['id'];new_ids.append(mid)
        cap=json.loads(template['capability_config_json']);v=cap['video'];refs=v['references']
        refs.update(promptMaxChars=spec['promptMax'],minImages=spec['minImages'],maxImages=spec['images'],maxAudios=spec['audios'],maxVideos=spec['videos'],maxImageBytes=0,maxAudioBytes=50000000 if item['target'].startswith('X-') else 0,maxVideoBytes=95000000 if item['target'].startswith('X-') else 0,maxAudioDurationSeconds=30 if '2.5' in item['alias'] else 15,maxVideoDurationSeconds=30 if item['target'].startswith('X-') else 15)
        v['duration']={'selection':'enum','values':[s for s in range(spec['min'],spec['max']+1) if s not in spec['exclude']],'default':5} if spec['exclude'] else {'selection':'range','min':spec['min'],'max':spec['max'],'step':1,'default':5}
        v.update(resolutions=spec['resolutions'],defaultResolution='720p',operations=['image_to_video','reference_to_video'] if spec['minImages'] else ['text_to_video','image_to_video','reference_to_video'],defaultOperation='reference_to_video' if spec['minImages'] else 'text_to_video')
        display=item['alias'].removesuffix('-N13');tags=[{'text':'N13','color':'orange'},{'text':'按次计费','color':'pink'},{'text':'sd2.5' if '2.5' in display else 'sd2.0','color':'blue'}]
        micro=int(decimal.Decimal(item['price']['720p'])*1000000)
        cs+="CREATE TEMP TABLE canvas_model_"+str(i)+" AS SELECT * FROM channel_models WHERE id="+lit(template['id'])+";"
        cs+="UPDATE canvas_model_"+str(i)+" SET id="+lit(mid)+",model_key="+lit(item['alias'])+",provider_model_key="+lit(item['alias'])+",display_name="+lit(display)+",description="+lit(item['description'])+",tags="+jb(tags)+",sort_order="+str(100+i)+",billing_mode='fixed_request',unit_price_microcredits="+str(micro)+",enabled=true,price_version=1,capability_version=1,capability_config_json="+jb(cap)+",display_category='special',created_at=now(),updated_at=now(),deleted_at=null;INSERT INTO channel_models SELECT * FROM canvas_model_"+str(i)+";"
        for resolution,price in item['price'].items():
            tid=next(t['id'] for t in owned['tiers'] if t['resolution']==resolution);new_tier_ids.append(tid);selector=json.dumps({'vquality':'2160p' if resolution=='4k' else resolution},separators=(',',':'))
            cs+="CREATE TEMP TABLE canvas_tier AS SELECT * FROM channel_model_price_tiers WHERE id="+lit(tier_template['id'])+";"
            cs+="UPDATE canvas_tier SET id="+lit(tid)+",channel_model_id="+lit(mid)+",provider_model_key="+lit(item['alias'])+",selector_key="+lit(selector)+",selector_json="+lit(selector)+",resolution="+lit(resolution)+",video_seconds=0,billing_mode='fixed_request',unit_price_microcredits="+str(int(decimal.Decimal(price)*1000000))+",cost_configured=false,cost_unit_price_microcredits=0,price_version=1,enabled=true,price_configured=true,created_at=now(),updated_at=now(),deleted_at=null;INSERT INTO channel_model_price_tiers SELECT * FROM canvas_tier;DROP TABLE canvas_tier;"
    cs+="UPDATE model_channels SET models_json=(select coalesce(json_agg(model_key order by sort_order,created_at,id),'[]')::text from channel_models where channel_id='CHANNEL_000043' and enabled=true and deleted_at is null),updated_at=now() WHERE id='CHANNEL_000043';COMMIT;"
    (root/'canvas-apply.sql').write_text(cs);db(cs,True)
    progress.update(stage='canvas_configured',canvas_model_ids=new_ids,canvas_tier_ids=new_tier_ids);write_journal(root/'progress.json',progress)
    after=snap();after_canvas=canvas_snap()
    old_channels={c['id']:c for c in before['existing_channels']};new_channels={c['id']:c for c in after['existing_channels']}
    assert {k:v for k,v in new_channels.items() if k!=channel}==old_channels,'existing channel config changed'
    assert [m for m in after['models'] if m['model_name'] not in ALIASES]==before['models'],'existing model metadata changed'
    assert [m for m in after_canvas['models'] if m['id'] not in new_ids]==canvas['models'],'existing canvas models changed'
    assert [t for t in after_canvas['tiers'] if t['id'] not in new_tier_ids]==canvas['tiers'],'existing canvas tiers changed'
    for row in after_canvas['models']:
        if row['id'] in new_ids:
            item=next(c for c in CATALOG if c['alias']==row['provider_model_key'])
            assert row['description']==item['description'] and row['display_category']=='special' and row['billing_mode']=='fixed_request'
    assert inspect('new-api')['State']['StartedAt']==live['State']['StartedAt'],'unexpected service restart'
    result={**progress,'stage':'complete','passed':True,'plugin_version':'1.2.0','public':public,'newapi_group':'video_value','canvas_category':'special','markup':'1.3','currency_basis':'existing 1 CNY equivalent per balance unit / canvas credit','no_restart':True,'real_supplier_calls':0,'existing_configs_unchanged':True}
    for name,value in [('after-newapi',after),('after-canvas',after_canvas),('result',result)]: (root/(name+'.json')).write_text(json.dumps(value,ensure_ascii=False,indent=2))
    (PACKAGE/'rollout-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
    print(json.dumps(result,ensure_ascii=False))

def rollback(root):
    """Stop this rollout's new routes; retain records, prices and plugin for accepted tasks.

    Never delete by public alias, or restore an older plugin while commit status
    is uncertain. The durable plan is authoritative even when progress was not
    written. Deliberate cleanup is a separate operation after task completion.
    """
    root=pathlib.Path(root).resolve()
    assert root.parent==pathlib.Path('/opt/proxy/newapi/ops-backups') and root.name.startswith('n13-request-rollout-')
    before=json.loads((root/'before-newapi.json').read_text());canvas=json.loads((root/'before-canvas.json').read_text())
    plan=json.loads((root/'recovery-plan.json').read_text())
    assert plan['version']==1,'unsupported recovery plan'
    channel=plan['channel_id'];owned=plan['canvas_models'];parent=plan['canvas_channel_id']
    assert type(channel) is int and channel>0 and channel not in {c['id'] for c in before['existing_channels']},'recovery channel is not new'
    assert parent=='CHANNEL_000043' and plan['channel_marker']=='N13 rollout '+root.name,'recovery ownership marker mismatch'
    mids=[m['id'] for m in owned];tids=[t['id'] for m in owned for t in m['tiers']]
    assert mids and tids and len(set(mids))==len(mids) and len(set(tids))==len(tids),'missing or duplicate recovery identities'
    assert not set(mids)&{m['id'] for m in canvas['models']} and not set(tids)&{t['id'] for t in canvas['tiers']},'recovery identity existed before rollout'
    # Stop new submissions first. Keep the channel and plugin so already
    # accepted tasks can still poll, settle and retrieve their media.
    marker=lit(plan['channel_marker'])
    sql="BEGIN;SET LOCAL lock_timeout='5s';LOCK TABLE channels,abilities IN SHARE ROW EXCLUSIVE MODE;"
    sql+="DO $g$ BEGIN IF EXISTS(select 1 from channels where id="+str(channel)+" and remark IS DISTINCT FROM "+marker+") THEN RAISE EXCEPTION 'Recovery channel ownership changed';END IF;END $g$;"
    sql+="UPDATE channels SET status=2 WHERE id="+str(channel)+" AND remark="+marker+";"
    sql+="UPDATE abilities SET enabled=false WHERE channel_id="+str(channel)+" AND EXISTS(select 1 from channels where id="+str(channel)+" and remark="+marker+");COMMIT;"
    try:
        db(sql)
        cs="BEGIN;SET LOCAL lock_timeout='5s';LOCK TABLE channel_models,channel_model_price_tiers,model_channels IN SHARE ROW EXCLUSIVE MODE;"
        for item in owned:
            mid=lit(item['id']);alias=lit(item['alias'])
            cs+="DO $g$ BEGIN IF EXISTS(select 1 from channel_models where id="+mid+" and (channel_id IS DISTINCT FROM "+lit(parent)+" or provider_model_key IS DISTINCT FROM "+alias+")) THEN RAISE EXCEPTION 'Recovery canvas ownership changed';END IF;END $g$;"
            for tier in item['tiers']:
                cs+="DO $g$ BEGIN IF EXISTS(select 1 from channel_model_price_tiers where id="+lit(tier['id'])+" and channel_model_id IS DISTINCT FROM "+mid+") THEN RAISE EXCEPTION 'Recovery tier ownership changed';END IF;END $g$;"
        cs+="UPDATE channel_model_price_tiers SET enabled=false WHERE id IN ("+','.join(lit(t) for t in tids)+") AND channel_model_id IN ("+','.join(lit(m) for m in mids)+");"
        cs+="UPDATE channel_models SET enabled=false WHERE id IN ("+','.join(lit(m) for m in mids)+") AND channel_id="+lit(parent)+";"
        cs+="UPDATE model_channels SET models_json=(select coalesce(json_agg(model_key order by sort_order,created_at,id),'[]')::text from channel_models where channel_id="+lit(parent)+" and enabled=true and deleted_at is null),updated_at=now() WHERE id="+lit(parent)+";COMMIT;"
        db(cs,True)
    finally:
        sync(['plugins','channels','options','models'])
    result={'recovered':True,'mode':'disable_new_routes','records_retained':True,'plugin_restored':False,'backup':str(root),'channel_id':channel}
    write_journal(root/'recovery-result.json',result)
    print(json.dumps(result))

if __name__=='__main__':
    if len(sys.argv)>1 and sys.argv[1]=='rollback':rollback(sys.argv[2])
    else:
        try:main()
        except Exception:
            root=globals().get('ACTIVE_ROLLOUT_ROOT')
            if root and (pathlib.Path(root)/'recovery-plan.json').exists():
                try:rollback(root)
                except Exception as rollback_error:print(json.dumps({'rollback_failed':type(rollback_error).__name__,'backup':root}))
            raise
