"""N19: Scenepond per-request Seedance 2.0 Fast (720p, ¥0.98/request).
stage    -> disabled channel + plugin + plaza/billing rows + canvas package & disabled rows (no traffic until the key is set)
activate -> enable routes and canvas rows after the supplier key is in place; read-only supplier discovery first
rollback -> restore the pre-stage snapshots
No real generation is sent by this script."""
import copy,datetime,fcntl,hashlib,importlib.util,json,os,pathlib,secrets,subprocess,sys,time,urllib.request,zipfile
os.umask(0o077)
P=pathlib.Path(__file__).parent
sp=importlib.util.spec_from_file_location('ops','/opt/proxy/newapi/ops/n13-fix-validation-20261123/rollout-per-request.py');o=importlib.util.module_from_spec(sp);sp.loader.exec_module(o)
CATALOG=json.loads((P/'n19-catalog.json').read_text(encoding='utf-8'));ITEM=CATALOG[0];ALIAS=ITEM['alias'];TARGET=ITEM['target']
SOURCE=(P/'n19-video.mjs').read_text(encoding='utf-8');SOURCE_HASH=hashlib.sha256(SOURCE.encode()).hexdigest()
PACKAGE_HASH=hashlib.sha256((P/'n19-video.yingce-plugin').read_bytes()).hexdigest()
NAME='N19-Seedance-按条';BASE_URL='https://open.scenepond.ai';GROUPS=['default','video_value']
KEYS=['billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr']
PRIVATE=['scenepond','open.scenepond.ai','scenepond-cs','fixture-private-key','provider-canary.invalid']
def rows(table,canvas=False):return o.read("select coalesce(json_agg(t),'[]') from (select * from "+table+' order by id)t',canvas)
def snapshot():
    return o.read("""select json_build_object(
    'channels',(select json_agg(to_jsonb(t)-array['used_quota','response_time','test_time','balance','balance_updated_time'] order by id) from channels t),
    'models',(select json_agg(t order by id) from models t),
    'abilities',(select json_agg(t) from (select * from abilities order by channel_id,model,"group")t),
    'options',(select json_agg(t) from (select * from options where key in ('billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr') order by key)t),
    'plugins',(select json_agg(t) from (select id,key,version,source_hash,active,enabled from task_plugins order by id)t))""")
def canvas():return {'models':rows('channel_models',True),'tiers':rows('channel_model_price_tiers',True),'parent':o.read("select json_build_object('id',id,'models_json',models_json,'retired_models_json',retired_models_json,'updated_at',updated_at) from model_channels where id='CHANNEL_000043'",True)}
def public(url='http://127.0.0.1:12211/api/pricing'):
    data=json.load(urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0'}),timeout=25));out={}
    for r in data['data']:
        r.pop('pricing_version',None)
        for k in ['enable_groups','supported_endpoint_types']:
            if k in r:r[k]=sorted(r[k])
        out[r['model_name']]=r
    return out
def catalog():
    return json.load(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:6666/api/model-catalog',headers={'User-Agent':'Mozilla/5.0'}),timeout=25))
def amount(v):return int(round(float(v)*1000000))
def insert(table,row):return 'insert into '+table+' select * from json_populate_record(null::'+table+','+o.jb(row)+'::json);'
def running_canvas():return o.read("select count(*) from tasks where status in ('pending','running','queued','processing','submitted','in_progress')",True)
def install_canvas(plan,root):
    data=pathlib.Path('/opt/image/mycanvas/data');registry=data/'plugin_registry.json'
    records=json.loads(registry.read_text());assert not any(r['id']=='n19-video' for r in records)
    assert json.loads((root/'canvas-plugin-registry-before.json').read_text())==records
    assert running_canvas()==0,'Canvas has active tasks; defer the package install'
    with zipfile.ZipFile(P/'n19-video.yingce-plugin') as z:manifest=json.loads(z.read('manifest.json'))
    assert manifest['id']=='n19-video' and manifest['version']=='1.0.0'
    owner=o.read("select json_build_object('user_id',user_id) from model_channels where id='CHANNEL_000043'",True)['user_id']
    o.write_journal(root/'before-n19-platform-state.json',o.read("select coalesce(json_agg(t),'[]') from plugin_platform_states t where plugin_id='n19-video'",True))
    stat=registry.stat();target=data/'plugin-packages'/(PACKAGE_HASH+'.yingce-plugin');assert not target.exists()
    target.write_bytes((P/'n19-video.yingce-plugin').read_bytes());os.chown(target,stat.st_uid,stat.st_gid);target.chmod(0o600)
    stamp=datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
    record={'id':'n19-video','manifest':manifest,'source':'uploaded','fileName':'n19-video.yingce-plugin','packagePath':target.name,'packageSha256':PACKAGE_HASH,'installedAt':stamp,'updatedAt':stamp}
    o.write_journal(root/'canvas-package-intent.json',record)
    tmp=registry.with_name('plugin_registry.n19.tmp');tmp.write_text(json.dumps(records+[record],ensure_ascii=False,indent=2));os.chown(tmp,stat.st_uid,stat.st_gid);tmp.chmod(stat.st_mode&0o777)
    assert json.loads(registry.read_text())==records and running_canvas()==0
    o.db("insert into plugin_platform_states(plugin_id,available,updated_by,created_at,updated_at) values ('n19-video',true,"+o.lit(owner)+",now(),now());",True)
    tmp.replace(registry)
    assert running_canvas()==0,'Canvas task arrived; package persisted, defer restart'
    subprocess.run(['docker','restart','mycanvas-backend-1'],check=True,capture_output=True,timeout=45)
    for _ in range(45):
        current=o.inspect('mycanvas-backend-1')
        if current['State'].get('Health',{}).get('Status')=='healthy':break
        time.sleep(1)
    else:raise RuntimeError('Canvas readiness timeout')
    now=json.loads(registry.read_text());canonical=lambda rs:{r['id']:{k:v for k,v in r.items() if k!='updatedAt'} for r in rs}
    assert canonical(now)==canonical(records+[record])
    plan['canvas_restarted_for_package']=True;plan['canvas_started_at']=current['State']['StartedAt']
def stage():
    assert not (P/'plan.json').exists(),'already staged'
    valid=json.loads((P/'validated.json').read_text());assert valid['passed'] and valid['source_hash']==SOURCE_HASH and valid['real_supplier_calls']==0
    b=snapshot();c=canvas();assert not any(p['key']=='n19-video' for p in b['plugins']) and not any(m['model_name']==ALIAS for m in b['models']) and not any(m['provider_model_key']==ALIAS for m in c['models'])
    root=pathlib.Path('/opt/proxy/newapi/ops-backups')/('n19-stage-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'));root.mkdir(mode=0o700)
    for name,value in [('before-newapi',b),('before-canvas',c),('public-before',public()),('canvas-plugin-registry-before',json.loads(pathlib.Path('/opt/image/mycanvas/data/plugin_registry.json').read_text()))]:o.write_journal(root/(name+'.json'),value)
    now=int(datetime.datetime.now().timestamp());cid=max(x['id'] for x in b['channels'])+1
    ch=copy.deepcopy(next(x for x in b['channels'] if x['id']==64))
    for k in ['id','key','models','model_mapping','name','status','created_time','test_time','response_time']:ch.pop(k,None)
    ch.update(id=cid,name=NAME,type=61,status=2,key='',base_url=BASE_URL,models=ALIAS,model_mapping=json.dumps({ALIAS:TARGET},ensure_ascii=False),group=','.join(GROUPS),priority=10,weight=10,auto_ban=0,created_time=now,test_time=0,response_time=0,tag='N19')
    setting=json.loads(ch.get('setting') or '{}');setting['task_plugin_key']='n19-video';ch['setting']=json.dumps(setting,ensure_ascii=False)
    m=copy.deepcopy(next(x for x in b['models'] if x['model_name']=='Seedance2.5-N17'))
    for k in ['id','model_name','description','tags','created_time','updated_time']:m.pop(k,None)
    m.update(model_name=ALIAS,description=ITEM['description'],tags='视频,N19,按条计费',status=1,created_time=now,updated_time=now)
    opts={x['key']:x['value'] for x in b['options']};new_opts={}
    for key in KEYS:
        val=json.loads(opts[key]);k=('n19-video::'+ALIAS) if key.endswith('plugin_billing_expr') else ALIAS;assert k not in val
        val[k]='tiered_expr' if key.endswith('billing_mode') else ITEM['expression'];new_opts[key]=json.dumps(val,ensure_ascii=False)
    tmpl=next(x for x in c['models'] if x['provider_model_key']=='Seedance2.0-fast-N17' and not x['deleted_at'])
    ttier=next(x for x in c['tiers'] if x['channel_model_id']==tmpl['id'] and not x['deleted_at'])
    mid='MODEL_N19_'+secrets.token_hex(10);tid='PTIER_N19_'+secrets.token_hex(10);stamp=datetime.datetime.now(datetime.timezone.utc).isoformat()
    cm=copy.deepcopy(tmpl);cap=json.loads(cm['capability_config_json']);v=cap['video'];s=ITEM['spec']
    v['references'].update(promptMaxChars=s['promptMax'],maxImages=s['images'],maxVideos=s['videos'],maxAudios=s['audios'])
    v.update(duration={'selection':'range','min':s['min'],'max':s['max'],'step':1,'default':5},ratios=s['ratios'],resolutions=s['resolutions'],operations=['text_to_video','image_to_video','reference_to_video'],defaultOperation='text_to_video')
    cm.update(id=mid,model_key=ALIAS,provider_model_key=ALIAS,channel_label=ALIAS,display_name='seedance',tags=json.dumps([{'text':'N19','color':'orange'},{'text':'按条计费','color':'pink'}],ensure_ascii=False),description=ITEM['description'],sort_order=int(tmpl['sort_order'])-1,protocol='n19-video',protocol_release=PACKAGE_HASH,billing_mode='fixed_request',unit_price_microcredits=amount(ITEM['price']['720p']),input_token_price_microcredits=0,output_token_price_microcredits=0,cached_token_price_microcredits=0,cache_write_token_price_microcredits=0,price_configured=True,enabled=False,price_version=1,capability_version=1,capability_config_json=json.dumps(cap,ensure_ascii=False,separators=(',',':')),created_at=stamp,updated_at=stamp,deleted_at=None)
    ct=copy.deepcopy(ttier);ct.update(id=tid,channel_model_id=mid,provider_model_key=ALIAS,selector_key=json.dumps({'vquality':'720p'},separators=(',',':')),selector_json=json.dumps({'vquality':'720p'},separators=(',',':')),resolution='720p',billing_mode='fixed_request',unit_price_microcredits=amount(ITEM['price']['720p']),cost_unit_price_microcredits=amount(ITEM['cost']['720p']),cost_configured=True,price_configured=True,enabled=True,price_version=1,created_at=stamp,updated_at=stamp,deleted_at=None)
    parent=c['parent'];names=json.loads(parent['models_json']);assert ALIAS not in names
    for name,value in [('after-canvas-model',cm),('after-canvas-tier',ct),('after-options',new_opts),('after-channel',{k:v for k,v in ch.items() if k!='key'})]:o.write_journal(root/(name+'.json'),value)
    sql="begin;set local lock_timeout='5s';lock table channels,abilities,models,options,task_plugins in share row exclusive mode;"
    sql+="insert into task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values ('n19-video',1,'1.0.0',"+o.lit(SOURCE)+",'"+SOURCE_HASH+"','text:N19',true,true,extract(epoch from now())::bigint,'Scenepond per-request Seedance 2.0 Fast 720p');"
    cols=[k for k in ch];sql+="insert into channels ("+','.join('"'+k+'"' for k in cols)+") select "+','.join('"'+k+'"' for k in cols)+" from json_populate_record(null::channels,"+o.jb(ch)+"::json);"
    mcols=[k for k in m];sql+="insert into models ("+','.join('"'+k+'"' for k in mcols)+") select "+','.join('"'+k+'"' for k in mcols)+" from json_populate_record(null::models,"+o.jb(m)+"::json);"
    for g in GROUPS:sql+="insert into abilities(\"group\",model,channel_id,enabled,priority,weight,tag) values ("+o.lit(g)+","+o.lit(ALIAS)+","+str(cid)+",false,10,10,'');"
    for key,val in new_opts.items():sql+="update options set value="+o.lit(val)+" where key="+o.lit(key)+" and value="+o.lit(opts[key])+";"
    sql+='commit;'
    cs="begin;set local lock_timeout='5s';lock table channel_models,channel_model_price_tiers,model_channels in share row exclusive mode;DO $g$ BEGIN IF (select models_json from model_channels where id='CHANNEL_000043') IS DISTINCT FROM "+o.lit(parent['models_json'])+" THEN RAISE EXCEPTION 'canvas directory changed';END IF;END $g$;"+insert('channel_models',cm)+insert('channel_model_price_tiers',ct)+"update model_channels set models_json="+o.jb(names+[ALIAS])+",updated_at=now() where id='CHANNEL_000043';commit;"
    undo="begin;set local lock_timeout='5s';delete from abilities where model="+o.lit(ALIAS)+";delete from channels where id="+str(cid)+";delete from models where model_name="+o.lit(ALIAS)+";delete from task_plugins where key='n19-video';"+''.join("update options set value="+o.lit(opts[k])+" where key="+o.lit(k)+";" for k in KEYS)+"commit;"
    cu="begin;delete from channel_model_price_tiers where id="+o.lit(tid)+";delete from channel_models where id="+o.lit(mid)+";update model_channels set models_json="+o.lit(parent['models_json'])+",updated_at=now() where id='CHANNEL_000043';delete from plugin_platform_states where plugin_id='n19-video';commit;"
    for name,text in [('apply-newapi.sql',sql),('apply-canvas.sql',cs),('rollback-newapi.sql',undo),('rollback-canvas.sql',cu)]:(root/name).write_text(text)
    plan={'backup':str(root),'channel_id':cid,'canvas_model':mid,'canvas_tier':tid,'source_hash':SOURCE_HASH,'package_hash':PACKAGE_HASH,'alias':ALIAS,'target':TARGET,'price':ITEM['price']['720p'],'started':{x:o.inspect(x)['State']['StartedAt'] for x in ['new-api','mycanvas-backend-1']}}
    o.write_journal(P/'plan.json',plan)
    o.db(sql);o.sync(['plugins','options','channels','models']);o.db(cs,True);install_canvas(plan,root);o.write_journal(P/'plan.json',plan)
    pl=o.read("select row_to_json(t) from (select id,version,active,enabled,source_hash from task_plugins where key='n19-video')t");assert pl['active'] and pl['source_hash']==SOURCE_HASH
    live=o.read("select row_to_json(t) from (select status,key from channels where id=%d)t"%cid);assert live['status']==2 and live['key']==''
    assert ALIAS not in public() and ALIAS not in {m.get('modelKey') for c in catalog()['data']['channels'] for m in c.get('models',[])}
    result={'staged':True,'channel_id':cid,'channel_name':NAME,'plugin':'n19-video 1.0.0','state':'disabled_until_key','canvas_package_installed':True,'canvas_rows':'disabled','visible_to_users':False,'real_generation_calls':0,'backup':str(root)}
    o.write_journal(P/'stage-result.json',result);print(json.dumps(result,ensure_ascii=False))
def activate():
    plan=json.loads((P/'plan.json').read_text());root=pathlib.Path(plan['backup'])
    valid=json.loads((P/'validated.json').read_text());assert valid['passed'] and valid['source_hash']==SOURCE_HASH==plan['source_hash']
    ch=o.read("select row_to_json(t) from (select id,status,key,base_url from channels where id=%d) t"%plan['channel_id']);assert ch['status']==2
    assert ch['key'].strip(),'channel key is empty: paste the supplier key for this channel first'
    key=ch['key'].strip()
    req=urllib.request.Request(BASE_URL+'/v1/models',headers={'Authorization':'Bearer '+key,'User-Agent':'Mozilla/5.0'})
    try:
        with urllib.request.urlopen(req,timeout=25) as r:ids={x.get('id') for x in json.load(r).get('data',[])}
    except Exception as e:raise RuntimeError('read-only supplier model listing failed: '+type(e).__name__)
    missing=[TARGET+'/'+op for op in ['text-to-video','image-to-video','reference-to-video'] if TARGET+'/'+op not in ids]
    assert not missing,('supplier key cannot see the operations',missing)
    o.write_journal(root/'before-activate.json',{'channel':{k:v for k,v in ch.items() if k!='key'},'visible_models':sorted(ids)})
    o.db("begin;set local lock_timeout='5s';lock table channels,abilities in share row exclusive mode;update channels set status=1 where id=%d and status=2 and key<>'';update abilities set enabled=true where channel_id=%d and model=%s;commit;"%(plan['channel_id'],plan['channel_id'],o.lit(plan['alias'])))
    o.sync(['channels','models'])
    o.db("begin;set local lock_timeout='5s';lock table channel_models in share row exclusive mode;update channel_models set enabled=true,updated_at=now() where id="+o.lit(plan['canvas_model'])+" and enabled=false;commit;",True)
    p=public()[plan['alias']];assert p['billing_mode']=='tiered_expr' and p['billing_expr']==ITEM['expression'] and set(p['enable_groups'])==set(GROUPS)
    raw=json.dumps(p,ensure_ascii=False);assert not any(n in raw for n in PRIVATE) and ('"%s"'%TARGET) not in raw
    cat=catalog();craw=json.dumps(cat,ensure_ascii=False);entry=next(m for c in cat['data']['channels'] for m in c.get('models',[]) if m.get('modelKey')==plan['alias'])
    t=entry['priceTiers'][0];assert t['billingMode']=='fixed_request' and t['unitPriceMicrocredits']==amount(ITEM['price']['720p'])
    assert not any(n in craw for n in PRIVATE)
    result={'passed':True,'model':plan['alias'],'channel_id':plan['channel_id'],'price_per_request':float(ITEM['price']['720p']),'billing_expr':ITEM['expression'],'groups':GROUPS,'visible_in_plaza':True,'visible_in_canvas':True,'supplier_markers_in_public_views':False,'real_generation_calls':0,'no_newapi_restart':True,'backup':str(root)}
    o.write_journal(P/'result.json',result);o.write_journal(root/'result.json',result);print(json.dumps(result,ensure_ascii=False))
lock=pathlib.Path('/opt/proxy/newapi/.codex-release.lock').open('a');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
if sys.argv[1:]==['stage']:stage()
elif sys.argv[1:]==['activate']:activate()
elif sys.argv[1:]==['rollback']:
    plan=json.loads((P/'plan.json').read_text());root=pathlib.Path(plan['backup'])
    o.db((root/'rollback-newapi.sql').read_text());o.sync(['plugins','options','channels','models']);o.db((root/'rollback-canvas.sql').read_text(),True);print(json.dumps({'rolled_back':True,'note':'canvas package files/registry entry remain; remove manually if desired','backup':str(root)}))
else:raise RuntimeError('Specify stage, activate or rollback')