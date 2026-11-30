"""Stage a credential-free disabled channel and disabled canvas entries after isolated acceptance."""
import copy,datetime,decimal,fcntl,hashlib,importlib.util,json,os,pathlib,secrets,subprocess,sys,time,urllib.request,zipfile
os.umask(0o077)
P=pathlib.Path(__file__).parent
sp=importlib.util.spec_from_file_location('ops','/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py')
o=importlib.util.module_from_spec(sp);sp.loader.exec_module(o)
catalog=json.loads((P/'per-request-catalog.json').read_text());aliases={x['alias'] for x in catalog}
source=(P/'n17-video.mjs').read_text();source_hash=hashlib.sha256(source.encode()).hexdigest()
package_hash=hashlib.sha256((P/'n17-video.yingce-plugin').read_bytes()).hexdigest()
KEYS=['billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr']
def rows(table,canvas=False):return o.read("select coalesce(json_agg(t),'[]') from (select * from "+table+' order by id)t',canvas)
def snapshot():
    return o.read("""select json_build_object(
    'channels',(select json_agg(to_jsonb(t)-array['used_quota','response_time','test_time','balance','balance_updated_time'] order by id) from channels t),
    'models',(select json_agg(t order by id) from models t),
    'abilities',(select json_agg(t) from (select * from abilities order by channel_id,model,"group")t),
    'options',(select json_agg(t) from (select * from options where key in ('billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr') order by key)t),
    'plugins',(select json_agg(t) from (select id,key,active,enabled,source_hash,version from task_plugins order by id)t))""")
def canvas():return {'models':rows('channel_models',True),'tiers':rows('channel_model_price_tiers',True),'parent':o.read("select json_build_object('id',id,'models_json',models_json,'retired_models_json',retired_models_json,'updated_at',updated_at) from model_channels where id='CHANNEL_000043'",True)}
def public(url='http://127.0.0.1:12211/api/pricing'):
    d=json.load(urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0'}),timeout=25));out={}
    for r in d['data']:
        r.pop('pricing_version',None)
        for k in ['enable_groups','supported_endpoint_types']:
            if k in r:r[k]=sorted(r[k])
        out[r['model_name']]=r
    return out
def amount(v):return int(decimal.Decimal(v)*1000000)
def insert(table,row):return 'insert into '+table+' select * from json_populate_record(null::'+table+','+o.jb(row)+'::json);'
def install_canvas():
    plan=json.loads((P/'plan.json').read_text());root=pathlib.Path(plan['backup']);data=pathlib.Path('/opt/image/mycanvas/data');registry=data/'plugin_registry.json'
    assert package_hash==plan['package_hash']
    assert json.loads((P/'canvas-catalog-fixture-result.json').read_text())['passed']
    assert json.loads((P/'wire-validation.json').read_text())['passed']
    records=json.loads(registry.read_text());assert not any(r['id']=='n17-video' for r in records)
    assert json.loads((root/'canvas-plugin-registry-before.json').read_text())==records
    running=lambda:o.read("select count(*) from tasks where status in ('pending','running','queued','processing','submitted','in_progress')",True)
    assert running()==0,'Canvas has active tasks; do not restart'
    assert o.inspect('mycanvas-backend-1')['Image']==plan['images']['mycanvas-backend-1']
    with zipfile.ZipFile(P/'n17-video.yingce-plugin') as z:manifest=json.loads(z.read('manifest.json'))
    assert manifest['id']=='n17-video' and manifest['version']=='1.0.0'
    owner=o.read("select json_build_object('user_id',user_id) from model_channels where id='CHANNEL_000043'",True)['user_id']
    before=o.read("select coalesce(json_agg(t),'[]') from plugin_platform_states t where plugin_id='n17-video'",True);assert before==[]
    o.write_journal(root/'before-n17-platform-state.json',before)
    stat=registry.stat();target=data/'plugin-packages'/(package_hash+'.yingce-plugin');assert not target.exists()
    target.write_bytes((P/'n17-video.yingce-plugin').read_bytes());os.chown(target,stat.st_uid,stat.st_gid);target.chmod(0o600)
    stamp=datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
    record={'id':'n17-video','manifest':manifest,'source':'uploaded','fileName':'n17-video.yingce-plugin','packagePath':target.name,'packageSha256':package_hash,'installedAt':stamp,'updatedAt':stamp}
    o.write_journal(root/'canvas-package-intent.json',record)
    tmp=registry.with_name('plugin_registry.n17.tmp');tmp.write_text(json.dumps(records+[record],ensure_ascii=False,indent=2));os.chown(tmp,stat.st_uid,stat.st_gid);tmp.chmod(stat.st_mode&0o777)
    assert json.loads(registry.read_text())==records and running()==0
    o.db("insert into plugin_platform_states(plugin_id,available,updated_by,created_at,updated_at) values ('n17-video',true,"+o.lit(owner)+",now(),now());",True)
    tmp.replace(registry)
    assert running()==0,'Canvas task arrived; package persisted, defer restart'
    subprocess.run(['docker','restart','mycanvas-backend-1'],check=True,capture_output=True,timeout=45)
    for _ in range(45):
        current=o.inspect('mycanvas-backend-1')
        if current['State'].get('Health',{}).get('Status')=='healthy':break
        time.sleep(1)
    else:raise RuntimeError('Canvas readiness timeout; new channel remains inactive')
    assert current['Image']==plan['images']['mycanvas-backend-1']
    now=json.loads(registry.read_text());canonical=lambda rs:{r['id']:{k:v for k,v in r.items() if k!='updatedAt'} for r in rs}
    assert canonical(now)==canonical(records+[record])
    plan['canvas_restarted_for_package']=True;plan['original_canvas_started_at']=plan['started']['mycanvas-backend-1'];plan['started']['mycanvas-backend-1']=current['State']['StartedAt'];o.write_journal(P/'plan.json',plan)
    print(json.dumps({'canvas_package_installed':True,'protocol':'n17-video','version':'1.0.0','healthy':True,'only_canvas_backend_restarted':True}))
def prepare():
    assert not (P/'plan.json').exists(),'Do not overwrite a prepared recovery plan'
    b=snapshot();c=canvas();assert not any(p['key']=='n17-video' for p in b['plugins'])
    assert not aliases&{m['model_name'] for m in b['models']}
    assert not aliases&{m['provider_model_key'] for m in c['models']}
    upstream=json.load(urllib.request.urlopen(urllib.request.Request('https://drama.dafeiyangapi.top/api/pricing',headers={'User-Agent':'Mozilla/5.0'}),timeout=25))
    latest={r['model_name']:r for r in upstream['data']}
    for item in catalog:
        tiers={r['resolution']:decimal.Decimal(r['unit_price']) for r in latest[item['target']]['video_pricing']}
        assert tiers=={r:decimal.Decimal(v) for r,v in item['cost'].items()}
        assert all(decimal.Decimal(item['price'][r])==price*decimal.Decimal('1.3') for r,price in tiers.items())
    root=pathlib.Path('/opt/proxy/newapi/ops-backups')/('n17-stage-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'));root.mkdir(mode=0o700)
    for name,value in [('before-newapi',b),('before-canvas',c),('public-before',public())]:o.write_journal(root/(name+'.json'),value)
    plan={'backup':str(root),'channel_id':max(x['id'] for x in b['channels'])+1,'models':[],'tiers':[],'source_hash':source_hash,'package_hash':package_hash,'started':{x:o.inspect(x)['State']['StartedAt'] for x in ['new-api','mycanvas-backend-1']},'images':{x:o.inspect(x)['Image'] for x in ['new-api','mycanvas-backend-1']}}
    template=next(x for x in c['models'] if x['provider_model_key']=='Seedance2.5-flash-N13' and not x['deleted_at'])
    tier_template=next(x for x in c['tiers'] if x['channel_model_id']==template['id'])
    candidate=copy.deepcopy(c);now=datetime.datetime.now(datetime.timezone.utc).isoformat();sort=max(x['sort_order'] for x in c['models'] if x['channel_id']=='CHANNEL_000043')+1
    for i,item in enumerate(catalog):
        spec=item['spec'];mid='MODEL_N17_'+secrets.token_hex(10);plan['models'].append(mid)
        m=copy.deepcopy(template);cap=json.loads(m['capability_config_json']);v=cap['video']
        v['references'].update(promptMaxChars=8000,minImages=0,maxImages=9,maxAudios=3,maxVideos=3,maxAudioDurationSeconds=15,maxVideoDurationSeconds=15,maxImageBytes=100000000,maxVideoBytes=100000000,maxAudioBytes=100000000)
        v.update(duration={'selection':'range','min':spec['min'],'max':15,'step':1,'default':5},ratios=spec['ratios'],defaultRatio='16:9',resolutions=spec['resolutions'],defaultResolution='480p',generateAudio={'supported':False,'default':False},watermark={'supported':False,'default':False},operations=['text_to_video','image_to_video','reference_to_video'],defaultOperation='text_to_video')
        cap['mediaTransport']={'image':'url','audio':'url','video':'url'}
        m.update(id=mid,model_key=item['alias'],provider_model_key=item['alias'],display_name='seedance',channel_label=item['alias'],description=item['description'],tags=json.dumps([{'text':'N17','color':'orange'},{'text':'按秒计费','color':'pink'}],ensure_ascii=False,separators=(',',':')),sort_order=sort+i,billing_mode='per_second',unit_price_microcredits=amount(item['price']['480p']),enabled=True,price_version=1,capability_version=1,capability_config_json=json.dumps(cap,ensure_ascii=False,separators=(',',':')),display_category='special',protocol='n17-video',protocol_release=package_hash,created_at=now,updated_at=now,deleted_at=None)
        candidate['models'].append(m)
        for res,price in item['price'].items():
            tid='PTIER_N17_'+secrets.token_hex(10);plan['tiers'].append(tid);t=copy.deepcopy(tier_template)
            canonical='2160p' if res=='4k' else res
            selector=json.dumps({'vquality':canonical},separators=(',',':'))
            t.update(id=tid,channel_model_id=mid,provider_model_key=item['alias'],selector_key=selector,selector_json=selector,resolution=canonical,video_seconds=0,billing_mode='per_second',unit_price_microcredits=amount(price),cost_configured=True,cost_unit_price_microcredits=amount(price),price_version=1,enabled=True,price_configured=True,created_at=now,updated_at=now,deleted_at=None)
            candidate['tiers'].append(t)
    assert len(plan['models'])==3 and len(plan['tiers'])==8
    o.write_journal(root/'after-canvas.json',candidate);o.write_journal(P/'config-fixture-result.json',{'backup':str(root)});o.write_journal(P/'plan.json',plan)
    print(json.dumps({'prepared':True,'models':3,'tiers':8,'backup':str(root)}))
def deploy():
    plan=json.loads((P/'plan.json').read_text());root=pathlib.Path(plan['backup']);load=lambda n:json.loads((root/(n+'.json')).read_text())
    valid=json.loads((P/'validated.json').read_text());cv=json.loads((P/'canvas-catalog-fixture-result.json').read_text());wire=json.loads((P/'wire-validation.json').read_text())
    assert valid['passed'] and valid['source_hash']==source_hash and valid['real_supplier_calls']==0
    assert cv['passed'] and cv['price_tiers_quoted']==8 and wire['passed']
    assert source_hash==plan['source_hash'] and package_hash==plan['package_hash']
    assert all(o.inspect(x)['Image']==v for x,v in plan['images'].items())
    b=load('before-newapi');c=load('before-canvas');candidate=load('after-canvas')
    assert snapshot()==b and canvas()==c,'Configuration changed since preparation'
    registry=json.loads(pathlib.Path('/opt/image/mycanvas/data/plugin_registry.json').read_text())
    assert any(r['id']=='n17-video' and r['packageSha256']==package_hash for r in registry),'Install the reviewed canvas package through the plugin center first'
    cid=plan['channel_id'];old=next(x for x in b['channels'] if x['id']==63)
    sql="begin;set local lock_timeout='5s';lock table channels,models,abilities,options,task_plugins in share row exclusive mode;"
    sql+="DO $g$ BEGIN IF EXISTS(select 1 from task_plugins where key='n17-video') OR EXISTS(select 1 from channels where id="+str(cid)+") THEN RAISE EXCEPTION 'N17 baseline changed';END IF;END $g$;"
    sql+="insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values ('n17-video',1,'1.0.0',"+o.lit(source)+','+o.lit(source_hash)+",'text:N17',true,true,extract(epoch from now())::bigint,'N17 unified video; channel disabled pending owner credentials');"
    channel=o.read('select row_to_json(t) from channels t where id=63');setting=json.loads(channel['setting']);setting['task_plugin_key']='n17-video';setting['proxy']=''
    channel.update(id=cid,name='N17-视频特惠-Seedance',key='',base_url='https://drama.dafeiyangapi.top',status=2,models=','.join(x['alias'] for x in catalog),model_mapping=json.dumps({x['alias']:x['target'] for x in catalog},ensure_ascii=False,separators=(',',':')),group='default,video_value',setting=json.dumps(setting,separators=(',',':')),used_quota=0,balance=0,balance_updated_time=0,test_time=0,response_time=0,created_time=int(datetime.datetime.now().timestamp()),remark='N17 / awaiting owner API key / '+root.name,param_override='',header_override='',test_model=catalog[0]['alias'],auto_ban=0,other_info='{}')
    sql+=insert('channels',channel)
    sql+="DO $seq$ DECLARE seq text; BEGIN seq:=pg_get_serial_sequence('channels','id'); IF seq IS NOT NULL THEN PERFORM setval(seq,greatest(coalesce(pg_sequence_last_value(seq::regclass),1),(select max(id) from channels)),true); END IF; END $seq$;"
    for item in catalog:
        for group in ['default','video_value']:sql+='insert into abilities("group",model,channel_id,enabled,priority,weight,tag) values ('+o.lit(group)+','+o.lit(item['alias'])+','+str(cid)+',false,10,10,\'\');'
    for option in b['options']:
        values=json.loads(option['value'])
        for item in catalog:
            key=('n17-video::' if option['key'].endswith('plugin_billing_expr') else '')+item['alias'];assert key not in values
            values[key]='tiered_expr' if option['key'].endswith('billing_mode') else item['expression']
        sql+="DO $g$ BEGIN IF (select value from options where key="+o.lit(option['key'])+") IS DISTINCT FROM "+o.lit(option['value'])+" THEN RAISE EXCEPTION 'Pricing changed';END IF;END $g$;update options set value="+o.jb(values)+' where key='+o.lit(option['key'])+';'
    for item in catalog:sql+='insert into models(model_name,description,icon,tags,vendor_id,endpoints,status,sync_official,created_time,updated_time,name_rule) values ('+o.lit(item['alias'])+','+o.lit(item['description'])+",'Doubao.Color','视频,N17,按秒计费',0,'{\"openai-video\":{\"path\":\"/v1/videos\",\"method\":\"POST\"}}',1,0,extract(epoch from now())::bigint,extract(epoch from now())::bigint,0);"
    sql+='commit;'
    cs="begin;set local lock_timeout='5s';lock table channel_models,channel_model_price_tiers in share row exclusive mode;"
    for m in candidate['models']:
        if m['id'] in plan['models']:m=copy.deepcopy(m);m['enabled']=False;cs+=insert('channel_models',m)
    for t in candidate['tiers']:
        if t['id'] in plan['tiers']:cs+=insert('channel_model_price_tiers',t)
    cs+='commit;'
    (root/'apply-newapi.sql').write_text(sql);(root/'apply-canvas.sql').write_text(cs)
    # Validate constraints in rollback-only transactions before the actual insertion.
    o.db(cs.removesuffix('commit;')+'rollback;',True)
    o.write_journal(root/'progress.json',{'stage':'applying','channel_id':cid})
    o.db(sql);sync=o.sync(['plugins','options','channels','models']);o.db(cs,True)
    a=snapshot();cc=canvas()
    assert [x for x in a['channels'] if x['id']!=cid]==b['channels']
    fresh=next(x for x in a['channels'] if x['id']==cid);assert fresh['status']==2 and fresh['key']=='' and json.loads(fresh['setting'])['task_plugin_key']=='n17-video'
    assert [x for x in a['models'] if x['model_name'] not in aliases]==b['models']
    assert [x for x in a['abilities'] if x['channel_id']!=cid]==b['abilities']
    assert all(not x['enabled'] for x in a['abilities'] if x['channel_id']==cid)
    assert [x for x in a['plugins'] if x['key']!='n17-video']==b['plugins']
    for opt in a['options']:
        actual=json.loads(opt['value']);previous=json.loads(next(x['value'] for x in b['options'] if x['key']==opt['key']))
        for item in catalog:
            key=('n17-video::' if opt['key'].endswith('plugin_billing_expr') else '')+item['alias'];assert actual.pop(key)==('tiered_expr' if opt['key'].endswith('billing_mode') else item['expression'])
        assert actual==previous
    assert [x for x in cc['models'] if x['id'] not in plan['models']]==c['models'] and all(not x['enabled'] for x in cc['models'] if x['id'] in plan['models'])
    assert [x for x in cc['tiers'] if x['id'] not in plan['tiers']]==c['tiers'] and cc['parent']==c['parent']
    for url in ['http://127.0.0.1:12211/api/pricing','https://www.delvesoul.com/api/pricing']:assert public(url)==load('public-before'),'Disabled draft affected public catalog'
    assert all(o.inspect(x)['State']['StartedAt']==v for x,v in plan['started'].items())
    result={'passed':True,'state':'staged_disabled_awaiting_owner_key','channel_id':cid,'models':sorted(aliases),'price_tiers':8,'groups':['default','video_value'],'plugin_version':'1.0.0','plugin_hash':source_hash,'canvas_protocol':'n17-video','canvas_package_hash':package_hash,'supplier_key_saved':False,'public_catalog_unchanged':True,'existing_models_prices_routing_unchanged':True,'newapi_not_restarted':True,'only_canvas_backend_restarted':plan.get('canvas_restarted_for_package',False),'real_supplier_calls':0,'backup':str(root)}
    o.write_journal(P/'staging-result.json',result);o.write_journal(root/'result.json',result);print(json.dumps(result,ensure_ascii=False))
lock=pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
if sys.argv[1:]==['prepare']:prepare()
elif sys.argv[1:]==['install-canvas']:install_canvas()
elif sys.argv[1:]==['deploy']:deploy()
else:raise RuntimeError('Specify prepare or deploy')
