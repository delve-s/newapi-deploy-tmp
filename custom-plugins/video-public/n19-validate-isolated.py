"""Run the production image against a private SQLite fixture and an isolated mock."""
import datetime, hashlib, http.cookiejar, json, os, pathlib, secrets, sqlite3, subprocess, sys, time, urllib.request, urllib.error, urllib.parse

os.umask(0o077)
PACKAGE = pathlib.Path(__file__).parent
CATALOG = json.loads((PACKAGE/'n19-catalog.json').read_text())
SOURCE = (PACKAGE/'n19-video.mjs').read_bytes()
SOURCE_HASH = hashlib.sha256(SOURCE).hexdigest()
BASE = pathlib.Path('/opt/proxy/newapi/ops-backups')

def run(args, timeout=35):
    p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if p.returncode: raise RuntimeError('Command failed: '+args[0]+': '+p.stderr[:350])
    return p.stdout

def inspect(name): return json.loads(run(['docker','inspect',name]))[0]

def main():
    root = BASE/('n19-validation-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    root.mkdir(mode=0o755)
    data = root/'gateway'; data.mkdir(mode=0o700)
    fixture=BASE/'n15-assets-20261114T021558Z/isolated'
    auth=json.loads((fixture/'auth-private.json').read_text())
    old=sqlite3.connect('file:'+str(fixture/'probe.db')+'?mode=ro',uri=True)
    new=sqlite3.connect(data/'probe.db');old.backup(new);old.close()
    suffix=secrets.token_hex(4)
    network,host,mock=['n19-'+kind+'-'+suffix for kind in ['net','host','mock']]
    run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(root/'mock.key'),'-out',str(data/'mock-cert.pem'),'-days','1','-subj','/CN='+mock,'-addext','subjectAltName=DNS:'+mock])
    live=inspect('new-api');live_image_id=live['Image'];candidate=os.environ.get('N13_CANDIDATE_IMAGE');live['Image']=inspect(candidate)['Id'] if candidate else live['Image'];containers=[];network_created=False
    mock_code='''import http.server,json,pathlib,ssl
root=pathlib.Path('/mock')
requests=[]
class Handler(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def reply(self,b,status=200,mime='application/json'):
  raw=json.dumps(b).encode() if mime=='application/json' else b
  self.send_response(status);self.send_header('Content-Type',mime);self.send_header('Content-Length',str(len(raw)));self.send_header('X-Upstream-Canary','provider-canary.invalid');self.end_headers();self.wfile.write(raw)
 def do_POST(self):
  assert self.path=='/v1/tasks'
  b=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  family='scenepond-cs/seedance-2.0-fast/'
  assert b.get('model') in [family+'text-to-video',family+'image-to-video',family+'reference-to-video']
  p=b.get('parameters') or {}
  assert isinstance(p.get('prompt'),str) and 1<=len(p['prompt'])<=5000
  assert p.get('resolution')=='720p' and 4<=p.get('duration',5)<=15 and p.get('aspect_ratio','16:9') in ['adaptive','21:9','16:9','9:16','4:3','1:1','3:4']
  assets=p.get('reference_assets',[])
  if b['model'].endswith('text-to-video'):assert not assets
  elif b['model'].endswith('image-to-video'):assert 1<=len(assets)<=2 and [x['role'] for x in assets] in (['first_frame'],['first_frame','last_frame']) and all(x['url'].startswith('https://') for x in assets) and all('media_type' not in x for x in assets)
  else:assert 1<=len(assets)<=12 and all(x.get('media_type') in ('image','video','audio') and x.get('role') in ('reference','first_frame','last_frame') for x in assets) and sum(x['media_type']=='image' for x in assets)<=9 and sum(x['media_type']=='video' for x in assets)<=3 and sum(x['media_type']=='audio' for x in assets)<=3
  assert self.headers.get('Authorization')=='Bearer fixture-private-key'
  requests.append(b);(root/'requests.json').write_text(json.dumps(requests))
  if p.get('prompt')=='upstream-error':return self.reply({'error':{'code':'provider_error','message':'provider-canary.invalid '+b.get('model','')+' fixture-private-key','retryable':False,'submission':'not_submitted'}},400)
  key='task_'+('failure_' if p.get('prompt')=='failure' else 'success_')+str(len(requests))
  return self.reply({'task_id':key,'model':b['model'],'status':'queued','progress':0,'created_at':1700000000,'finished_at':0,'error':None,'links':{'self':'/v1/tasks/'+key,'artifacts':'/v1/tasks/'+key+'/artifacts'}})
 def do_GET(self):
  parts=self.path.split('/');tid=parts[3] if len(parts)>3 else ''
  if self.path.endswith('/artifacts/video/content'):
   assert self.headers.get('Authorization')=='Bearer fixture-private-key'
   raw=b'0000ftypfixture';start=0;end=len(raw)-1;status=200
   if self.headers.get('Range')=='bytes=0-3':end=3;status=206
   self.send_response(status);self.send_header('Content-Type','video/mp4');self.send_header('Content-Length',str(end-start+1));self.send_header('X-Upstream-Canary','provider-canary.invalid');self.send_header('Content-Disposition','attachment; filename="provider-canary.invalid.mp4"');self.send_header('Content-Location','https://provider-canary.invalid/private')
   if status==206:self.send_header('Content-Range',f'bytes {start}-{end}/{len(raw)}')
   self.end_headers();self.wfile.write(raw[start:end+1]);return
  if self.path.endswith('/artifacts'):
   return self.reply({'task_id':tid,'artifacts':[{'key':'video','type':'video','mime_type':'video/mp4','content_url':'/v1/tasks/'+tid+'/artifacts/video/content','expires_at':1701209660}]})
  original=requests[int(tid.rsplit('_',1)[-1])-1]
  if original['parameters'].get('prompt')=='recovery pending' and not (root/'recovery-disabled').exists():return self.reply({'task_id':tid,'status':'processing','progress':50,'error':None,'links':{'self':'/v1/tasks/'+tid,'artifacts':'/v1/tasks/'+tid+'/artifacts'}})
  failed='failure_' in tid
  return self.reply({'task_id':tid,'model':original['model'],'status':'failed' if failed else 'succeeded','progress':0 if failed else 100,'created_at':1700000000,'finished_at':1700000060,'error':{'code':'provider_error','message':'provider-canary.invalid H-secret-model fixture-private-key','retryable':False,'charged':False} if failed else None,'links':{'self':'/v1/tasks/'+tid,'artifacts':'/v1/tasks/'+tid+'/artifacts'}})
 def do_HEAD(self):self.do_GET()
server=http.server.ThreadingHTTPServer(('0.0.0.0',8080),Handler)
tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain('/mock/gateway/mock-cert.pem','/mock/mock.key');server.socket=tls.wrap_socket(server.socket,server_side=True);server.serve_forever()
'''
    (root/'mock.py').write_text(mock_code);(root/'mock.py').chmod(0o644)
    (root/'requests.json').write_text('[]')
    new.execute('delete from tasks')
    new.execute('delete from logs')
    new.execute('update users set quota=1000000000000,used_quota=0,request_count=0,status=1,role=1')
    new.execute('update tokens set status=1,expired_time=-1,remain_quota=1000000000000,used_quota=0,unlimited_quota=1,model_limits_enabled=0')
    new.execute('update channels set status=2')
    models=[r['alias'] for r in CATALOG]
    mapping={r['alias']:r['target'] for r in CATALOG}
    new.execute('update channels set status=1,base_url=?,key=?,models=?,model_mapping=?,setting=?,settings=?,priority=100,auto_ban=0 where id=2',
      ('https://'+mock+':8080','fixture-private-key',','.join(models),json.dumps(mapping),json.dumps({'task_plugin_key':'n19-video'}),'{"disable_task_polling_sleep":true}'))
    new.execute('delete from abilities')
    for model in models:new.execute('insert into abilities ("group",model,channel_id,enabled,priority,weight) values (?,?,?,?,?,?)',('default',model,2,1,100,1))
    new.execute('update task_plugins set active=0')
    new.execute('insert into task_plugins (key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark) values (?,?,?,?,?,?,?,?,?,?)',('n19-video',1,'1.0.0',SOURCE.decode(),SOURCE_HASH,'',1,1,int(time.time()),'isolated N19 task validation'))
    expr={r['alias']:r['expression'] for r in CATALOG}
    for k,v in {'fetch_setting.allowed_ports':'["8080"]','fetch_setting.domain_filter_mode':'true','fetch_setting.domain_list':json.dumps([mock]),'fetch_setting.allow_private_ip':'true','ServerAddress':'http://gateway.example.invalid','TaskPublicAddress':'http://gateway.example.invalid','log_setting.user_export_enabled':'true','billing_setting.billing_mode':json.dumps({m:'tiered_expr' for m in models}),
      'billing_setting.billing_expr':json.dumps(expr),'billing_setting.plugin_billing_expr':json.dumps({'n19-video::'+m:v for m,v in expr.items()}),'GroupRatio':'{"default":1}',
      'ModelPrice':'{}','ModelRatio':json.dumps({m:1 for m in models})}.items():
        new.execute('insert or replace into options (key,value) values (?,?)',(k,v))
    new.commit();new.close()
    def count():return len(json.loads((root/'requests.json').read_text()))
    try:
        run(['docker','network','create','--internal',network]);network_created=True
        run(['docker','run','-d','--name',mock,'--network',network,'--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','-v',str(root)+':/mock:rw','--entrypoint','python3','7ed9eb732b11','/mock/mock.py']);containers.append(mock)
        run(['docker','run','-d','--name',host,'--network',network,'-e','SQLITE_PATH=/data/probe.db','-e','SSL_CERT_FILE=/data/mock-cert.pem','-e','SESSION_SECRET='+secrets.token_hex(32),'-e','BATCH_UPDATE_ENABLED=false','-e','MEMORY_CACHE_ENABLED=true','-e','NODE_TYPE=master','-e','TASK_POLL_INTERVAL=1','-e','TASK_POLL_MAX_FAILURES=3','-v',str(data)+':/data',live['Image']]);containers.append(host)
        ip=inspect(host)['NetworkSettings']['Networks'][network]['IPAddress'];base='http://'+ip+':3000'
        deadline=time.monotonic()+45
        while time.monotonic()<deadline:
            try:
                if urllib.request.urlopen(base+'/api/status',timeout=2).status==200:break
            except Exception:time.sleep(1)
        else:raise RuntimeError('Isolated readiness timeout')
        opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        login=urllib.request.Request(base+'/api/user/login',data=json.dumps({'username':auth['username'],'password':auth['password']}).encode(),headers={'Content-Type':'application/json','Origin':base})
        with opener.open(login,timeout=15) as response:
            logged=json.load(response);assert logged.get('success'),'isolated fixture login rejected'
        def api(path,body=None,key=True,method=None,user_session=False,extra_headers=None):
            h={'User-Agent':'Mozilla/5.0'}
            if key and not user_session:h['Authorization']='Bearer '+auth['gateway_key']
            if user_session:
                h['Authorization']='Bearer '+logged['data']['access_token']
                h['New-Api-User']=str(auth['user_id'])
            if body is not None:h['Content-Type']='application/json'
            h.update(extra_headers or {})
            q=urllib.request.Request(base+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=method)
            try:r=opener.open(q,timeout=15)
            except urllib.error.HTTPError as ex:r=ex
            with r:
                raw=r.read();headers=dict(r.headers)
                try:b=json.loads(raw)
                except Exception:b=raw.decode('utf-8','replace')
                return r.status,b,headers
        def taskrow(tid):
            with sqlite3.connect(data/'probe.db') as db:
                db.row_factory=sqlite3.Row
                row=db.execute('select * from tasks where task_id=?',(tid,)).fetchone()
                return dict(row) if row else None
        def terminal(tid):
            deadline=time.monotonic()+60
            while time.monotonic()<deadline:
                r=taskrow(tid)
                if r and r['status'] in ['SUCCESS','FAILURE']:return r
                api('/v1/videos/'+tid);time.sleep(0.3)
            raise RuntimeError('Fixture task not terminal')
        def public_clean(value):
            s=json.dumps(value,ensure_ascii=False)
            for needle in ['scenepond','open.scenepond.ai','provider-canary.invalid','fixture-private-key','H-secret-model','task_success_','task_failure_']:
                assert needle not in s,'supplier information exposed'
        cases=[];tids=[];submitted=[]
        for item in CATALOG:
            for resolution in item['spec']['resolutions']:
                body={'model':item['alias'],'prompt':'@图1 @音频1 @视频1 isolated success','seconds':item['spec']['max'],'resolution':resolution,'ratio':'9:16','images':['https://media.example.invalid/a.png'],'audios':['https://media.example.invalid/a.mp3'],'videos':['https://media.example.invalid/a.mp4']}
                status,out,_=api('/v1/videos',body);assert status==200,(item['alias'],status,out)
                public_clean(out);tid=out['id'];tids.append(tid);submitted.append((item,resolution,tid))
        for item,resolution,tid in submitted:
            row=terminal(tid);assert row['status']=='SUCCESS'
            expected=round(float(item['price'][resolution])*500000)
            assert row['quota']==expected,(item['alias'],resolution,row['quota'],expected)
            for path in ['/v1/videos/'+tid,'/v1/tasks/'+tid,'/v1/tasks/'+tid+'/artifacts']:
                status,out,headers=api(path);assert status==200,(path,status,out);public_clean(out);public_clean(headers)
                if path.startswith('/v1/videos/'):
                    # This supplier's task API does not echo generation parameters, so the public view carries
                    # identity and status only; seconds/resolution stay in the billing snapshot.
                    assert out.get('id')==tid and out.get('status')=='completed',out
            cases.append(item['alias']+' '+resolution+' per-request quota and private public views')
        item=CATALOG[0];frame_start='https://media.example.invalid/start.png';frame_end='https://media.example.invalid/end.png'
        def probe(extra,label,sent_check,seconds=5):
            before=count();body={'model':item['alias'],'prompt':'isolated '+label,'seconds':seconds,'resolution':'720p',**extra}
            status,out,_=api('/v1/videos',body);assert status==200,(label,status,out);public_clean(out);assert count()==before+1
            sent=json.loads((root/'requests.json').read_text())[-1];sent_check(sent)
            row=terminal(out['id']);assert row['status']=='SUCCESS'
            assert row['quota']==round(float(item['price']['720p'])*500000),(label,row['quota'])
            status,out,_=api('/v1/videos/'+out['id']);assert status==200 and out.get('status')=='completed',out;public_clean(out)
        family='scenepond-cs/seedance-2.0-fast/'
        probe({},'text default',lambda s:s['model']==family+'text-to-video' and s['parameters']=={'prompt':'isolated text default','aspect_ratio':'16:9','duration':5,'resolution':'720p'})
        probe({'first_image':frame_start,'last_image':frame_end,'ratio':'16:9'},'frame pair',lambda s:s['model']==family+'image-to-video' and s['parameters']['aspect_ratio']=='16:9' and s['parameters']['reference_assets']==[{'url':frame_start,'role':'first_frame'},{'url':frame_end,'role':'last_frame'}],seconds=15)
        probe({'content':[{'type':'text','text':'isolated frame single'},{'type':'image_url','role':'first_frame','image_url':{'url':frame_start}}],'ratio':'Auto'},'frame single',lambda s:s['model']==family+'image-to-video' and s['parameters']['aspect_ratio']=='adaptive' and s['parameters']['reference_assets']==[{'url':frame_start,'role':'first_frame'}])
        probe({'images':['https://media.example.invalid/a.png'],'videos':['https://media.example.invalid/v.mp4'],'audios':['https://media.example.invalid/a.mp3'],'first_image':frame_start},'mixed refs',lambda s:s['model']==family+'reference-to-video' and s['parameters']['reference_assets']==[{'url':'https://media.example.invalid/a.png','role':'reference','media_type':'image'},{'url':'https://media.example.invalid/v.mp4','role':'reference','media_type':'video'},{'url':'https://media.example.invalid/a.mp3','role':'reference','media_type':'audio'},{'url':frame_start,'role':'first_frame','media_type':'image'}])
        cases.append('text, image-to-video (pair and single) and reference-to-video map to the supplier operations with one flat charge')
        for extra in [{'last_image':frame_end},{'audios':['https://media.example.invalid/a.mp3']},{'images':['http://media.example.invalid/a.png']},{'images':['https://media.example.invalid/%s.png'%i for i in range(10)]},{'resolution':'480p'},{'prompt':'x'*5001}]:
            before=count();status,out,_=api('/v1/videos',{'model':item['alias'],'prompt':'isolated rejected','seconds':5,'resolution':'720p',**extra})
            assert status==400 and count()==before,(extra,status,out);public_clean(out)
        cases.append('last frame alone, audio-only, non-HTTPS, too many images, 480p and oversized prompts are rejected before submission')
        # Failed generation refunds exactly its reservation and logs no supplier data.
        body={'model':CATALOG[0]['alias'],'prompt':'failure','seconds':5,'resolution':'720p'}
        status,out,_=api('/v1/videos',body);assert status==200,out
        row=terminal(out['id']);assert row['status']=='FAILURE' and row['quota']==0,row
        status,out,_=api('/v1/videos/'+out['id']);public_clean(out);cases.append('terminal failure refunded and sanitized')
        second_body={'model':CATALOG[0]['alias'],'prompt':'failure','seconds':15,'resolution':'720p','first_image':frame_start}
        status,second_failure,_=api('/v1/videos',second_body);assert status==200,second_failure
        second_row=terminal(second_failure['id']);assert second_row['status']=='FAILURE' and second_row['quota']==0
        cases.append('per-request terminal failure refunds its full reservation for image-to-video')
        before=count();status,out,_=api('/v1/videos',{**body,'prompt':'upstream-error'});assert status==400;assert count()==before+1
        (root/'synthetic-upstream-error-response.json').write_text(json.dumps(out,ensure_ascii=False,indent=2))
        public_clean(out);cases.append('upstream submission error sanitized')
        for patch in [{'seconds':0},{'seconds':16},{'resolution':'8k'},{'n':2},{'audios':['https://media.example.invalid/a.mp3']}]:
            before=count();status,out,_=api('/v1/videos',{**body,'prompt':'invalid',**patch});assert status==400,(patch,status,out);assert count()==before;public_clean(out)
        cases.append('invalid input neither submitted nor charged')
        # A caller cannot override the selected task count, mapped upstream model or price facts.
        status,out,_=api('/v1/videos',{**body,'prompt':'tampered client usage','requests':999,'metadata':{'requests':0,'resolution':'4k'}})
        assert status==200,out;row=terminal(out['id']);assert row['quota']==round(float(CATALOG[0]['price']['720p'])*500000);cases.append('client facts cannot change the duration charge')
        status,out,_=api('/api/pricing',key=False);assert status==200;public_clean(out);cases.append('public catalog contains aliases only')
        status,out,_=api('/v1/tasks/'+tids[0]+'/artifacts');assert status==200;public_clean(out)
        link=out['artifacts'][0]['content_url'];parts=urllib.parse.urlsplit(link);content_path=parts.path+'?'+parts.query
        for method,headers,expected in [('GET',{},200),('HEAD',{},200),('GET',{'Range':'bytes=0-3'},206)]:
            status,out,head=api(content_path,key=False,method=method,extra_headers=headers);assert status==expected,(method,status,out);public_clean(head)
            if method=='GET':assert out==('0000' if expected==206 else '0000ftypfixture'),out
        cases.append('signed media GET HEAD Range and response headers private')
        for path in [parts.path,content_path+'tampered']:
            status,out,head=api(path,key=False);assert status in [401,403,404],(status,out);public_clean(out);public_clean(head)
        cases.append('missing and invalid media signatures denied')
        # Normal API-key log views, if supported by this build, must also be sanitized.
        for path in ['/api/log/self','/api/audit/self','/api/task/self','/api/user/models']:
            status,out,_=api(path,user_session=True);assert status==200,(path,status,out)
            assert isinstance(out,dict) and out.get('success'),(path,out)
            public_clean(out);cases.append(path+' ordinary-user view hides upstream information')
        for path in ['/api/log/token','/v1/models']:
            status,out,head=api(path);assert status==200,(path,status,out);public_clean(out);cases.append(path+' ordinary API-key view private')
        status,out,head=api('/api/log/self/export?start_timestamp='+str(int(time.time())-3600)+'&end_timestamp='+str(int(time.time())+60),user_session=True)
        assert status==200;public_clean(out)
        lines=[json.loads(line) for line in out.splitlines()] if isinstance(out,str) else [out]
        assert lines[-1].get('success') is True,(status,out)
        cases.append('ordinary-user log export private')
        # Recovery disables new routing but retains the channel/plugin records.
        # Hold this task in the mock until the runtime cache confirms disablement.
        status,out,_=api('/v1/videos',{**body,'prompt':'recovery pending'})
        assert status==200,out;accepted=out['id']
        assert taskrow(accepted)['status'] not in ['SUCCESS','FAILURE']
        with sqlite3.connect(data/'probe.db') as db:
            db.execute('update channels set status=2 where id=2')
            db.execute('update abilities set enabled=0 where channel_id=2')
            marker='fixture-sync-'+secrets.token_hex(8);now=int(time.time())
            db.execute('insert into system_tasks(task_id,type,status,payload,state,result,error,locked_by,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)',
              (marker,'sync_channels','pending','{"node":"isolated-recovery"}','','','','',now,now))
        deadline=time.monotonic()+55
        while time.monotonic()<deadline:
            with sqlite3.connect(data/'probe.db') as db:
                ready=db.execute('select status from system_tasks where task_id=?',(marker,)).fetchone()[0]
            if ready=='succeeded':break
            time.sleep(.3)
        else:raise RuntimeError('isolated channel-disable sync timed out')
        previous=count();status,out,_=api('/v1/videos',{**body,'prompt':'must not be submitted'})
        assert 400<=status<600 and count()==previous,(status,out);public_clean(out)
        cases.append('recovery blocks new submissions without calling the supplier')
        (root/'recovery-disabled').touch()
        row=terminal(accepted);assert row['status']=='SUCCESS' and row['quota']==round(float(CATALOG[0]['price']['720p'])*500000)
        status,out,headers=api('/v1/videos/'+accepted+'/content');assert status==200 and out=='0000ftypfixture',(status,out)
        public_clean(headers);cases.append('accepted task completes settles and downloads after channel disablement')
        result={'passed':True,'cases':cases,'real_supplier_calls':0,'production_changed':False,'image_id':live['Image'],'production_image_id':live_image_id,'source_hash':SOURCE_HASH,'root':str(root),'mock_submissions':count()}
        (root/'validation-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
        (PACKAGE/'validated.json').write_text(json.dumps(result,ensure_ascii=False,indent=2));print(json.dumps(result,ensure_ascii=False))
    finally:
        for container in reversed(containers):
            (root/(container+'.log')).write_text(run(['docker','logs','--tail','100',container]))
            run(['docker','rm','-f',container])
        if network_created:run(['docker','network','rm',network])

if __name__=='__main__':main()
