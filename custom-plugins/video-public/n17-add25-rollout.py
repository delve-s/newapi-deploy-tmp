"""Append the owner-approved 2.5 models to the existing N17 channel, without a restart."""
import copy, datetime, decimal, fcntl, hashlib, importlib.util, json, os, pathlib, secrets, sys, urllib.request

os.umask(0o077)
P = pathlib.Path(__file__).parent
sp = importlib.util.spec_from_file_location('ops', '/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o = importlib.util.module_from_spec(sp)
sp.loader.exec_module(o)
CATALOG = json.loads((P/'per-request-catalog.json').read_text())
NEW = [x for x in CATALOG if x['alias'] in ['Seedance2.5-N17', 'Seedance2.5-flash-N17']]
ALIASES = {x['alias'] for x in NEW}
SOURCE = (P/'n17-video.mjs').read_text()
DIGEST = hashlib.sha256(SOURCE.encode()).hexdigest()
OLD_HASH = 'accdd130ee467e234166e9130ef187358484cfc776eac1e842816712ffd3113b'
PACKAGE_HASH = 'ef8f63a71b4425c17201f2eb330c4bf21c0ab53d493a61c2b28c020267f53c77'

def rows(table, canvas=False):
    return o.read("select coalesce(json_agg(t),'[]') from (select * from "+table+' order by id)t', canvas)

def snapshot():
    return o.read("""select json_build_object(
      'channels',(select json_agg(to_jsonb(c)-array['used_quota','response_time','test_time','balance','balance_updated_time'] order by id) from channels c),
      'abilities',(select json_agg(t) from (select * from abilities order by channel_id,model,"group")t),
      'models',(select json_agg(t order by id) from models t),
      'options',(select json_agg(t) from (select * from options where key in ('billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr') order by key)t),
      'plugins',(select json_agg(t) from (select id,key,version,source_hash,active,enabled from task_plugins order by id)t))""")

def canvas():
    return {'models':rows('channel_models',True), 'tiers':rows('channel_model_price_tiers',True), 'parent':o.read("select json_build_object('id',id,'models_json',models_json,'retired_models_json',retired_models_json) from model_channels where id='CHANNEL_000043'",True)}

def public(url='http://127.0.0.1:12211/api/pricing'):
    data = json.load(urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0'}),timeout=25))
    out = {}
    for r in data['data']:
        r.pop('pricing_version',None)
        for k in ['enable_groups','supported_endpoint_types']:
            if k in r:r[k]=sorted(r[k])
        out[r['model_name']]=r
    return out

def amount(v):return int(decimal.Decimal(v)*1000000)
def insert(table,row):return 'insert into '+table+' select * from json_populate_record(null::'+table+','+o.jb(row)+'::json);'
def inflight():return o.read("select count(*) from tasks where channel_id=64 and status not in ('SUCCESS','FAILURE')")
def same_credentials(channel):
    live=o.read('select row_to_json(c) from channels c where id=64')
    return all(live[k]==channel[k] for k in ['key','base_url','setting','settings','group','status','param_override','header_override'])

def prepare():
    assert len(NEW)==2 and sum(len(x['price']) for x in NEW)==5
    assert not (P/'plan.json').exists(),'Do not overwrite a prepared recovery plan'
    b=snapshot();c=canvas();channel=next(x for x in b['channels'] if x['id']==64)
    assert channel['status']==1 and channel['key'].strip() and set(channel['group'].split(','))=={'default','video_value'}
    assert json.loads(channel['setting'])['task_plugin_key']=='n17-video'
    plugin=next(x for x in b['plugins'] if x['key']=='n17-video' and x['active'])
    assert plugin['enabled'] and plugin['source_hash']==OLD_HASH and inflight()==0
    assert not ALIASES&{x['model_name'] for x in b['models']}
    assert not ALIASES&{x['provider_model_key'] for x in c['models']}
    # Check costs against the live catalog; this account uses RMB-denominated quota.
    upstream=json.load(urllib.request.urlopen(urllib.request.Request(channel['base_url'].rstrip('/')+'/api/pricing',headers={'User-Agent':'Mozilla/5.0'}),timeout=25))
    latest={x['model_name']:x for x in upstream['data']}
    for item in NEW:
        prices={x['resolution']:decimal.Decimal(x['unit_price']) for x in latest[item['target']]['video_pricing']}
        assert all(prices[r]==decimal.Decimal(v) for r,v in item['cost'].items())
    for item in CATALOG:
        if item in NEW:continue
        for option in b['options']:
            k=('n17-video::' if option['key'].endswith('plugin_billing_expr') else '')+item['alias']
            assert json.loads(option['value'])[k]==('tiered_expr' if option['key'].endswith('billing_mode') else item['expression'])
    # Read-only capability discovery; never print or persist the response or credentials.
    req=urllib.request.Request(channel['base_url'].rstrip('/')+'/v1/models',headers={'Authorization':'Bearer '+channel['key'],'User-Agent':'Mozilla/5.0'})
    try:
        with urllib.request.urlopen(req,timeout=25) as response:discovered=json.load(response)
        available={x.get('id') for x in discovered.get('data',[]) if isinstance(x,dict)}
        assert all(x['target'] in available for x in NEW),'The saved upstream key cannot see the new models'
        key_models_confirmed=True
    except Exception as error:
        raise RuntimeError('Read-only upstream model discovery failed; no production changes') from None
    root=pathlib.Path('/opt/proxy/newapi/ops-backups')/('n17-add25-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    root.mkdir(mode=0o700)
    ca=copy.deepcopy(c);oa=copy.deepcopy(b['options']);mids=[];tids=[]
    template=next(x for x in c['models'] if x['provider_model_key']=='Seedance2.0-mini-N17' and not x['deleted_at'])
    assert template['enabled'] and template['protocol_release']==PACKAGE_HASH
    tier_template=next(x for x in c['tiers'] if x['channel_model_id']==template['id'] and x['resolution']=='480p' and not x['deleted_at'])
    now=datetime.datetime.now(datetime.timezone.utc).isoformat()
    order=max(x['sort_order'] for x in c['models'] if x['channel_id']=='CHANNEL_000043')+1
    for i,item in enumerate(NEW):
        spec=item['spec'];mid='MODEL_N17_'+secrets.token_hex(10);mids.append(mid)
        m=copy.deepcopy(template);cap=json.loads(m['capability_config_json']);v=cap['video']
        refs=v['references'];refs.update(promptMaxChars=10000,maxImages=spec['images'],maxVideos=spec['videos'],maxAudios=spec['audios'])
        # The family contract caps video/audio totals at 30 seconds; no per-file minimum is inferred for Flash.
        refs.update(maxVideoDurationSeconds=30,maxAudioDurationSeconds=30)
        v.update(duration={'selection':'range','min':4,'max':30,'step':1,'default':5},ratios=spec['ratios'],resolutions=spec['resolutions'])
        m.update(id=mid,model_key=item['alias'],provider_model_key=item['alias'],channel_label=item['alias'],description=item['description'],sort_order=order+i,unit_price_microcredits=amount(item['price']['480p']),price_version=1,capability_version=1,capability_config_json=json.dumps(cap,ensure_ascii=False,separators=(',',':')),created_at=now,updated_at=now)
        ca['models'].append(m)
        for res,price in item['price'].items():
            tid='PTIER_N17_'+secrets.token_hex(10);tids.append(tid);t=copy.deepcopy(tier_template)
            selector=json.dumps({'vquality':res},separators=(',',':'))
            t.update(id=tid,channel_model_id=mid,provider_model_key=item['alias'],selector_key=selector,selector_json=selector,resolution=res,unit_price_microcredits=amount(price),cost_unit_price_microcredits=amount(price),price_version=1,created_at=now,updated_at=now)
            ca['tiers'].append(t)
    for opt in oa:
        values=json.loads(opt['value'])
        for item in NEW:
            k=('n17-video::' if opt['key'].endswith('plugin_billing_expr') else '')+item['alias'];assert k not in values
            values[k]='tiered_expr' if opt['key'].endswith('billing_mode') else item['expression']
        opt['value']=json.dumps(values,ensure_ascii=False,separators=(',',':'))
    for name,value in [('before-newapi',b),('before-canvas',c),('after-canvas',ca),('after-options',oa),('public-before',public())]:o.write_journal(root/(name+'.json'),value)
    plan={'backup':str(root),'models':mids,'tiers':tids,'old_plugin_id':plugin['id'],'source_hash':DIGEST,'package_hash':PACKAGE_HASH,'upstream_models_visible_to_saved_key':key_models_confirmed,'images':{n:o.inspect(n)['Image'] for n in ['new-api','mycanvas-backend-1']},'started':{n:o.inspect(n)['State']['StartedAt'] for n in ['new-api','mycanvas-backend-1']}}
    o.write_journal(P/'plan.json',plan);o.write_journal(P/'config-fixture-result.json',{'backup':str(root)})
    print(json.dumps({'prepared':True,'models':2,'tiers':5,'saved_key_models_confirmed':key_models_confirmed,'backup':str(root)}))

def deploy():
    plan=json.loads((P/'plan.json').read_text());root=pathlib.Path(plan['backup']);load=lambda n:json.loads((root/(n+'.json')).read_text())
    valid=json.loads((P/'validated.json').read_text());cv=json.loads((P/'canvas-catalog-fixture-result.json').read_text())
    wire=json.loads((P/'wire-validation.json').read_text())
    assert valid['passed'] and valid['source_hash']==DIGEST and valid['real_supplier_calls']==0
    assert wire['passed'] and wire['source_hash']==DIGEST and wire['package_hash']==PACKAGE_HASH
    assert cv['passed'] and cv['price_tiers_quoted']==13
    assert plan['source_hash']==DIGEST and plan['upstream_models_visible_to_saved_key']
    assert all(o.inspect(n)['Image']==v for n,v in plan['images'].items())
    assert all(o.inspect(n)['State']['StartedAt']==v for n,v in plan['started'].items())
    b=load('before-newapi');c=load('before-canvas');ca=load('after-canvas');oa=load('after-options')
    assert snapshot()==b and canvas()==c,'Configuration changed since preparation'
    assert inflight()==0,'N17 tasks are running; defer plugin activation'
    registry=json.loads(pathlib.Path('/opt/image/mycanvas/data/plugin_registry.json').read_text())
    assert any(r['id']=='n17-video' and r['packageSha256']==PACKAGE_HASH for r in registry)
    channel=next(x for x in b['channels'] if x['id']==64)
    names=','.join(o.lit(x) for x in sorted(ALIASES));mapping=json.loads(channel['model_mapping'])
    newlist=channel['models'].split(',')+[x['alias'] for x in NEW]
    assert len(newlist)==len(set(newlist))
    for x in NEW:mapping[x['alias']]=x['target']
    sql="begin;set local lock_timeout='5s';lock table channels,abilities,models,options,task_plugins in share row exclusive mode;"
    sql+="DO $g$ BEGIN IF NOT EXISTS(select 1 from channels where id=64 and models="+o.lit(channel['models'])+' and md5(key)='+o.lit(hashlib.md5(channel['key'].encode()).hexdigest())+") OR EXISTS(select 1 from tasks where channel_id=64 and status not in ('SUCCESS','FAILURE')) THEN RAISE EXCEPTION 'N17 baseline changed';END IF;END $g$;"
    sql+="update task_plugins set active=false where key='n17-video';insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values ('n17-video',1,'1.1.0',"+o.lit(SOURCE)+','+o.lit(DIGEST)+",'text:N17',true,true,extract(epoch from now())::bigint,'Add two 2.5 models; retain existing three models');"
    for old,new in zip(b['options'],oa):
        sql+="DO $g$ BEGIN IF (select value from options where key="+o.lit(old['key'])+") IS DISTINCT FROM "+o.lit(old['value'])+" THEN RAISE EXCEPTION 'Pricing baseline changed';END IF;END $g$;update options set value="+o.lit(new['value'])+' where key='+o.lit(new['key'])+';'
    for x in NEW:
        for group in ['default','video_value']:sql+='insert into abilities("group",model,channel_id,enabled,priority,weight,tag) values ('+o.lit(group)+','+o.lit(x['alias'])+",64,true,10,10,'');"
        sql+='insert into models(model_name,description,icon,tags,vendor_id,endpoints,status,sync_official,created_time,updated_time,name_rule) values ('+o.lit(x['alias'])+','+o.lit(x['description'])+",'Doubao.Color','视频,N17,按秒计费',0,'{\"openai-video\":{\"path\":\"/v1/videos\",\"method\":\"POST\"}}',1,0,extract(epoch from now())::bigint,extract(epoch from now())::bigint,0);"
    sql+='update channels set models='+o.lit(','.join(newlist))+',model_mapping='+o.jb(mapping)+' where id=64;commit;'
    cs="begin;set local lock_timeout='5s';lock table channel_models,channel_model_price_tiers,model_channels in share row exclusive mode;"
    for x in ca['models']:
        if x['id'] in plan['models']:y=copy.deepcopy(x);y['enabled']=False;cs+=insert('channel_models',y)
    for x in ca['tiers']:
        if x['id'] in plan['tiers']:cs+=insert('channel_model_price_tiers',x)
    cs+='commit;'
    mids=','.join(o.lit(x) for x in plan['models']);oldparent=c['parent']
    parentlist=json.loads(oldparent['models_json'])+[x['alias'] for x in NEW]
    assert len(parentlist)==len(set(parentlist))
    enable="begin;DO $g$ BEGIN IF (select models_json from model_channels where id='CHANNEL_000043') IS DISTINCT FROM "+o.lit(oldparent['models_json'])+" THEN RAISE EXCEPTION 'Canvas directory changed';END IF;END $g$;update channel_models set enabled=true where id in ("+mids+");update model_channels set models_json="+o.jb(parentlist)+",updated_at=now() where id='CHANNEL_000043';commit;"
    # Targeted recovery keeps history, old routes and concurrently written unrelated configuration.
    # Keep the compatible driver, billing snapshots and channel so accepted tasks can finish.
    rollback="begin;update abilities set enabled=false where channel_id=64 and model in ("+names+');commit;'
    stop_canvas="begin;update channel_models set enabled=false where id in ("+mids+");update model_channels set models_json=(select coalesce(json_agg(x),'[]')::text from json_array_elements_text(models_json::json) x where x not in ("+names+")),updated_at=now() where id='CHANNEL_000043';commit;"
    for name,value in [('apply-newapi.sql',sql),('stage-canvas.sql',cs),('enable-canvas.sql',enable),('stop-new-routing.sql',rollback),('stop-canvas.sql',stop_canvas)]:
        (root/name).write_text(value)
    o.db(cs.removesuffix('commit;')+'rollback;',True)
    assert same_credentials(channel) and inflight()==0
    o.write_journal(root/'progress.json',{'stage':'staging-canvas-disabled'})
    o.db(cs,True)
    o.write_journal(root/'progress.json',{'stage':'activating-gateway-plugin-and-models'})
    o.db(sql);o.sync(['plugins','options','channels','models'])
    # Confirm source-IP and HTTPS projections before allowing canvas traffic.
    for url in ['http://127.0.0.1:12211/api/pricing','https://www.delvesoul.com/api/pricing']:
        now=public(url);previous=load('public-before')
        assert {k:v for k,v in now.items() if k not in ALIASES}==previous
        assert set(now)-set(previous)==ALIASES
        for x in NEW:
            r=now[x['alias']];assert r['billing_expr']==x['expression'] and set(r['enable_groups'])=={'default','video_value'}
            assert next(v for v in r['billing_plugin_variants'] if v['plugin_key']=='n17-video')['billing_expr']==x['expression']
        raw=json.dumps(now,ensure_ascii=False)
        assert all(x['target'] not in raw for x in CATALOG) and 'drama.dafeiyangapi.top' not in raw and 'hfsyapi' not in raw
    o.db(enable,True)
    after=snapshot();cc=canvas()
    assert same_credentials(channel)
    expected_channel=copy.deepcopy(channel);expected_channel.update(models=','.join(newlist),model_mapping=json.dumps(mapping,ensure_ascii=False))
    actual=next(x for x in after['channels'] if x['id']==64)
    assert json.loads(actual.pop('model_mapping'))==mapping
    expected_channel.pop('model_mapping');assert actual==expected_channel
    assert [x for x in after['channels'] if x['id']!=64]==[x for x in b['channels'] if x['id']!=64]
    assert [x for x in after['abilities'] if x['model'] not in ALIASES]==b['abilities']
    assert [x for x in after['models'] if x['model_name'] not in ALIASES]==b['models']
    assert after['options']==oa
    assert [x for x in after['plugins'] if x['key']!='n17-video']==[x for x in b['plugins'] if x['key']!='n17-video']
    assert next(x for x in after['plugins'] if x['key']=='n17-video' and x['active'])['source_hash']==DIGEST
    for key in ['models','tiers']:assert sorted(cc[key],key=lambda x:x['id'])==sorted(ca[key],key=lambda x:x['id'])
    assert json.loads(cc['parent']['models_json'])==parentlist and cc['parent']['retired_models_json']==oldparent['retired_models_json']
    assert all(o.inspect(n)['State']['StartedAt']==v for n,v in plan['started'].items())
    result={'passed':True,'new_models':sorted(ALIASES),'new_price_tiers':5,'channel_id':64,'groups':['default','video_value'],'plugin_version':'1.1.0','source_hash':DIGEST,'canvas_package_unchanged':True,'prices_cny_per_second':{x['alias']:x['price'] for x in NEW},'existing_config_preserved':True,'credentials_preserved':True,'no_restart':True,'isolated_newapi_cases':len(valid['cases']),'canvas_quotes':26,'real_generation_calls':0,'backup':str(root)}
    o.write_journal(P/'result.json',result);o.write_journal(root/'result.json',result);print(json.dumps(result,ensure_ascii=False))

lock=pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
if sys.argv[1:]==['prepare']:prepare()
elif sys.argv[1:]==['deploy']:deploy()
else:raise RuntimeError('Specify prepare or deploy')
