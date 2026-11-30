"""Add only the four approved N13 aliases; preserve old disabled routing and history."""
import datetime,decimal,fcntl,hashlib,importlib.util,json,os,pathlib,secrets,sys,urllib.request

os.umask(0o077)
P=pathlib.Path(__file__).parent
spec=importlib.util.spec_from_file_location('ops','/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o=importlib.util.module_from_spec(spec);spec.loader.exec_module(o)
catalog=json.loads((P/'per-request-catalog.json').read_text())
source=(P/'n13-video.mjs').read_text();source_hash=hashlib.sha256(source.encode()).hexdigest()
aliases={r['alias'] for r in catalog}
KEYS=['billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr']

def rows(table,where='true',canvas=False):
    return o.read('select coalesce(json_agg(t),\'[]\') from (select * from '+table+' where '+where+' order by id)t',canvas)

def newapi_snapshot():
    return o.read("""select json_build_object(
      'channels',(select json_agg(to_jsonb(c)-array['used_quota','response_time','test_time','balance','balance_updated_time'] order by id) from channels c),
      'models',(select json_agg(m order by id) from models m),
      'abilities',(select json_agg(a order by channel_id,model,"group") from abilities a),
      'options',(select json_agg(o order by key) from options o where key in ('billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr')),
      'plugins',(select json_agg(p order by id) from task_plugins p where key='n13-video'))""")

def canvas_snapshot():
    return {'models':rows('channel_models',canvas=True),'tiers':rows('channel_model_price_tiers',canvas=True),'parent':o.read("select json_build_object('id',id,'models_json',models_json,'retired_models_json',retired_models_json,'updated_at',updated_at) from model_channels where id='CHANNEL_000043'",True)}

def public():
    value=json.load(urllib.request.urlopen('http://127.0.0.1:12211/api/pricing',timeout=20))
    out={}
    for row in value['data']:
        row.pop('pricing_version',None)
        for field in ['enable_groups','supported_endpoint_types']:
            if field in row:row[field]=sorted(row[field])
        out[row['model_name']]=row
    return out

def amount(price):return int(decimal.Decimal(price)*1000000)

def insert(table,row):
    return 'insert into '+table+' select * from json_populate_record(null::'+table+','+o.jb(row)+'::json);'

def prepare():
    assert json.loads((P/'validated.json').read_text())['source_hash']==source_hash
    before=newapi_snapshot();canvas=canvas_snapshot()
    assert not aliases & {r['model_name'] for r in before['models']}
    assert not aliases & {r['provider_model_key'] for r in canvas['models']}
    old_channel=next(r for r in before['channels'] if r['id']==57)
    assert old_channel['status']==2
    assert o.read("select count(*) from tasks where platform='n13-video' and status not in ('SUCCESS','FAILURE')")==0
    upstream=json.load(urllib.request.urlopen(urllib.request.Request('https://xdfd22.top/api/pricing',headers={'User-Agent':'Mozilla/5.0'}),timeout=25))
    latest={r['model_name']:r for r in upstream['data']}
    for item in catalog:
        assert item['target'] in latest
        assert latest[item['target']]['generation_capabilities']['resolutions']==item['spec']['resolutions']
        for price in item['cost'].values():assert str(price) in latest[item['target']]['billing_expr']
    root=pathlib.Path('/opt/proxy/newapi/ops-backups')/('n13-current-four-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'));root.mkdir(mode=0o700)
    o.write_journal(root/'before-newapi.json',before);o.write_journal(root/'before-canvas.json',canvas);o.write_journal(root/'public-before.json',public())
    plan={'backup':str(root),'source_hash':source_hash,'previous_plugin':next(r for r in before['plugins'] if r['active']),'channel_id':max(r['id'] for r in before['channels'])+1,'marker':'N13 approved four '+root.name,'model_ids':[],'tier_ids':[],'image_id':o.inspect('new-api')['Image'],'newapi_started_at':o.inspect('new-api')['State']['StartedAt'],'canvas_started_at':o.inspect('mycanvas-backend-1')['State']['StartedAt']}
    # Clone the already-working N13 canvas binding, keeping its shared NewAPI key server-side.
    template=next(m for m in canvas['models'] if m['provider_model_key']=='Seedance2.0-mini-720p-N13')
    assert template['protocol']=='n14-video'
    tier_template=next(t for t in canvas['tiers'] if t['channel_model_id']==template['id'])
    after=json.loads(json.dumps(canvas))
    sort=max(m['sort_order'] for m in canvas['models'] if m['channel_id']=='CHANNEL_000043')+1
    now=datetime.datetime.now(datetime.timezone.utc).isoformat()
    for index,item in enumerate(catalog):
        s=item['spec'];mid='MODEL_N13_'+secrets.token_hex(10);plan['model_ids'].append(mid)
        model=dict(template);cap=json.loads(template['capability_config_json']);v=cap['video'];ref=v['references']
        ref.update(minImages=0,maxImages=s['images'],maxAudios=s['audios'],maxVideos=s['videos'],maxAudioDurationSeconds=0,maxVideoDurationSeconds=30 if item['target'].startswith('P-') else 0)
        v.update(duration={'selection':'range','min':s['min'],'max':s['max'],'step':1,'default':5},resolutions=s['resolutions'],defaultResolution='720p',defaultOperation='text_to_video',operations=['text_to_video','image_to_video','reference_to_video'])
        mode='per_second' if item['unit']=='seconds' else 'fixed_request'
        tags=[{'text':'N13','color':'orange'},{'text':'按秒计费' if mode=='per_second' else '按条计费','color':'pink'}]
        model.update(id=mid,model_key=item['alias'],provider_model_key=item['alias'],display_name='seedance',channel_label=item['alias'],description=item['description'],tags=json.dumps(tags,ensure_ascii=False,separators=(',',':')),sort_order=sort+index,billing_mode=mode,unit_price_microcredits=amount(item['price']['720p']),enabled=True,price_version=1,capability_version=1,capability_config_json=json.dumps(cap,ensure_ascii=False,separators=(',',':')),display_category='special',created_at=now,updated_at=now,deleted_at=None)
        after['models'].append(model)
        for res,price in item['price'].items():
            tid='PTIER_N13_'+secrets.token_hex(10);plan['tier_ids'].append(tid)
            tier=dict(tier_template);selector=json.dumps({'vquality':res},separators=(',',':'))
            tier.update(id=tid,channel_model_id=mid,provider_model_key=item['alias'],selector_key=selector,selector_json=selector,resolution=res,video_seconds=0,billing_mode=mode,unit_price_microcredits=amount(price),cost_configured=True,cost_unit_price_microcredits=amount(price),price_version=1,enabled=True,price_configured=True,created_at=now,updated_at=now,deleted_at=None)
            after['tiers'].append(tier)
    o.write_journal(root/'after-canvas.json',after)
    o.write_journal(P/'plan.json',plan);o.write_journal(P/'config-fixture-result.json',{'backup':str(root)})
    print(json.dumps({'prepared':True,'backup':str(root),'models':len(catalog),'tiers':len(plan['tier_ids'])}))

def deploy():
    plan=json.loads((P/'plan.json').read_text());root=pathlib.Path(plan['backup'])
    assert source_hash==plan['source_hash']
    valid=json.loads((P/'validated.json').read_text());cv=json.loads((P/'canvas-catalog-fixture-result.json').read_text())
    assert valid['passed'] and cv['passed'] and valid['real_supplier_calls']==0
    assert o.inspect('new-api')['Image']==plan['image_id']
    before=json.loads((root/'before-newapi.json').read_text());canvas=json.loads((root/'before-canvas.json').read_text());after_canvas=json.loads((root/'after-canvas.json').read_text())
    assert newapi_snapshot()==before and canvas_snapshot()==canvas,'Configuration changed since validation'
    cid=plan['channel_id'];active=plan['previous_plugin'];old_channel=next(r for r in before['channels'] if r['id']==57)
    sql="begin;set local lock_timeout='5s';lock table channels,models,abilities,options,task_plugins in share row exclusive mode;"
    sql+="DO $g$ BEGIN IF EXISTS(select 1 from tasks where platform='n13-video' and status not in ('SUCCESS','FAILURE')) OR NOT EXISTS(select 1 from task_plugins where id="+str(active['id'])+" and active=true and source_hash="+o.lit(active['source_hash'])+") THEN RAISE EXCEPTION 'Plugin baseline changed';END IF;END $g$;"
    for item in catalog:sql+="DO $g$ BEGIN IF EXISTS(select 1 from models where model_name="+o.lit(item['alias'])+") THEN RAISE EXCEPTION 'Alias exists';END IF;END $g$;"
    sql+="insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values ('n13-video',1,'1.3.0',"+o.lit(source)+','+o.lit(source_hash)+",'text:N13',true,false,extract(epoch from now())::bigint,'Add four current video models; retain historical support');update task_plugins set active=false where key='n13-video' and active=true;update task_plugins set active=true where key='n13-video' and source_hash="+o.lit(source_hash)+" and version='1.3.0';"
    sql+="create temp table fresh_channel as select * from channels where id=57;update fresh_channel set id="+str(cid)+",name='N13-视频特惠-精选',status=2,models="+o.lit(','.join(r['alias'] for r in catalog))+",model_mapping="+o.jb({r['alias']:r['target'] for r in catalog})+",\"group\"='default,video_value',used_quota=0,test_time=0,response_time=0,created_time=extract(epoch from now())::bigint,remark="+o.lit(plan['marker'])+";insert into channels select * from fresh_channel;"
    sql+="DO $seq$ DECLARE seq text; BEGIN seq:=pg_get_serial_sequence('channels','id'); IF seq IS NOT NULL THEN PERFORM setval(seq,greatest(coalesce(pg_sequence_last_value(seq::regclass),1),(select max(id) from channels)),true); END IF; END $seq$;"
    for item in catalog:
        for group in ['default','video_value']:sql+='insert into abilities("group",model,channel_id,enabled,priority,weight,tag) select '+o.lit(group)+','+o.lit(item['alias'])+',id,false,priority,weight,tag from fresh_channel;'
    for option in before['options']:
        values=json.loads(option['value']);key=option['key']
        for item in catalog:
            name='n13-video::'+item['alias'] if key.endswith('plugin_billing_expr') else item['alias'];assert name not in values
            values[name]='tiered_expr' if key.endswith('billing_mode') else item['expression']
        sql+="DO $g$ BEGIN IF (select value from options where key="+o.lit(key)+") IS DISTINCT FROM "+o.lit(option['value'])+" THEN RAISE EXCEPTION 'Pricing changed';END IF;END $g$;update options set value="+o.jb(values)+' where key='+o.lit(key)+';'
    for item in catalog:
        tags='视频,N13,'+('按秒计费' if item['unit']=='seconds' else '按条计费')
        sql+='insert into models(model_name,description,icon,tags,vendor_id,endpoints,status,sync_official,created_time,updated_time,name_rule) values ('+o.lit(item['alias'])+','+o.lit(item['description'])+",'Doubao.Color',"+o.lit(tags)+",0,'{\"openai-video\":{\"path\":\"/v1/videos\",\"method\":\"POST\"}}',1,0,extract(epoch from now())::bigint,extract(epoch from now())::bigint,0);"
    sql+='commit;'
    cs="begin;set local lock_timeout='5s';lock table channel_models,channel_model_price_tiers,model_channels in share row exclusive mode;"
    for row in after_canvas['models']:
        if row['id'] in plan['model_ids']:
            stage=dict(row);stage['enabled']=False;cs+=insert('channel_models',stage)
    for row in after_canvas['tiers']:
        if row['id'] in plan['tier_ids']:cs+=insert('channel_model_price_tiers',row)
    cs+='commit;'
    (root/'newapi-apply.sql').write_text(sql);(root/'canvas-apply.sql').write_text(cs)
    o.write_journal(root/'recovery-plan.json',plan)
    try:
        o.db(sql);o.sync(['plugins','options','channels','models']);o.db(cs,True)
        o.db('begin;update channels set status=1 where id='+str(cid)+' and remark='+o.lit(plan['marker'])+';update abilities set enabled=true where channel_id='+str(cid)+';commit;')
        sync=o.sync(['channels','models'])
        mid_sql=','.join(o.lit(m) for m in plan['model_ids'])
        o.db("begin;update channel_models set enabled=true where id in ("+mid_sql+");update model_channels set models_json=(select coalesce(json_agg(model_key order by sort_order,created_at,id),'[]')::text from channel_models where channel_id='CHANNEL_000043' and enabled=true and deleted_at is null),updated_at=now() where id='CHANNEL_000043';commit;",True)
        now=public();old=json.loads((root/'public-before.json').read_text())
        assert set(now)-set(old)==aliases and {k:v for k,v in now.items() if k not in aliases}==old
        for item in catalog:
            row=now[item['alias']];assert row['billing_expr']==item['expression'] and row['description']==item['description'];assert set(row['enable_groups'])=={'default','video_value'}
        raw=json.dumps(now,ensure_ascii=False)
        assert all(r['target'] not in raw for r in catalog) and 'xdfd22.top' not in raw
        current=newapi_snapshot();cc=canvas_snapshot()
        assert [r for r in current['channels'] if r['id']!=cid]==before['channels']
        assert [r for r in current['models'] if r['model_name'] not in aliases]==before['models']
        assert [r for r in current['abilities'] if r['channel_id']!=cid]==before['abilities']
        assert [r for r in cc['models'] if r['id'] not in plan['model_ids']]==canvas['models']
        assert [r for r in cc['tiers'] if r['id'] not in plan['tier_ids']]==canvas['tiers']
        assert o.inspect('new-api')['State']['StartedAt']==plan['newapi_started_at']
        assert o.inspect('mycanvas-backend-1')['State']['StartedAt']==plan['canvas_started_at']
        result={'passed':True,'backup':str(root),'channel_id':cid,'models':sorted(aliases),'plugin_version':'1.3.0','source_hash':source_hash,'markup':'30%','groups':['default','video_value'],'canvas_protocol':'n14-video','canvas_category':'special','new_canvas_tiers':len(plan['tier_ids']),'existing_channels_models_prices_unchanged':True,'no_restart':True,'real_supplier_generation_tests':0,'public_catalog_sanitized':True,'sync':sync}
        o.write_journal(root/'result.json',result);o.write_journal(P/'rollout-result.json',result);print(json.dumps(result,ensure_ascii=False))
    except BaseException:
        # Once a task may have been accepted, stop new routing without deleting its driver or billing snapshot.
        o.db('begin;update channels set status=2 where id='+str(cid)+' and remark='+o.lit(plan['marker'])+';update abilities set enabled=false where channel_id='+str(cid)+' and exists(select 1 from channels where id='+str(cid)+' and remark='+o.lit(plan['marker'])+');commit;')
        mids=','.join(o.lit(m) for m in plan['model_ids'])
        o.db("begin;update channel_models set enabled=false where id in ("+mids+");update model_channels set models_json=(select coalesce(json_agg(model_key order by sort_order,created_at,id),'[]')::text from channel_models where channel_id='CHANNEL_000043' and enabled=true and deleted_at is null),updated_at=now() where id='CHANNEL_000043';commit;",True)
        o.sync(['plugins','options','channels','models']);print(json.dumps({'new_routes_disabled':True,'history_preserved':True,'backup':str(root)}));raise

lock=pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
if sys.argv[1:] == ['prepare']:prepare()
elif sys.argv[1:] == ['deploy']:deploy()
else:raise RuntimeError('Specify prepare or deploy')
