"""Exercise actual recovery SQL in a disposable PostgreSQL container, synthetic rows only."""
import hashlib
import json
import pathlib
import secrets
import subprocess
import time

PACKAGE=pathlib.Path(__file__).parent
QUERIES=json.loads((PACKAGE/'recovery-sql-fixture.json').read_text())
name='n13-recovery-test-'+secrets.token_hex(5)

def run(args,**kw):
    return subprocess.run(args,capture_output=True,text=True,timeout=35,**kw)

def query(sql,check=True):
    p=run(['docker','exec','-i',name,'psql','-U','fixture','-d','fixture','-XqAt','-v','ON_ERROR_STOP=1'],input=sql)
    if check and p.returncode:raise RuntimeError(p.stderr)
    return p

def production_identity():
    p=run(['docker','inspect','--format','{{.Image}} {{.State.StartedAt}}','new-api'])
    assert p.returncode==0
    return p.stdout.strip()

setup="""
DROP SCHEMA public CASCADE;CREATE SCHEMA public;
CREATE TABLE channels(id int primary key,remark text,status int);
CREATE TABLE abilities(channel_id int,enabled boolean);
CREATE TABLE channel_models(id text primary key,channel_id text,provider_model_key text,enabled boolean,model_key text,sort_order int,created_at timestamptz,deleted_at timestamptz);
CREATE TABLE channel_model_price_tiers(id text primary key,channel_model_id text,enabled boolean);
CREATE TABLE model_channels(id text primary key,models_json text,updated_at timestamptz);
CREATE TABLE tasks(task_id text primary key,channel_id int,status text);
CREATE TABLE options(key text,value text);
CREATE TABLE task_plugins(key text,source_hash text,active boolean);
INSERT INTO channels VALUES (57,'existing',1),(58,'N13 rollout n13-request-rollout-fixture',1),(59,'another channel',1);
INSERT INTO abilities VALUES (57,true),(58,true),(59,true);
INSERT INTO channel_models VALUES
 ('MODEL_N13_our','CHANNEL_000043','Seedance2.0-mini-标准-N13',true,'new-model',100,now(),null),
 ('unrelated-model','another-channel','Seedance2.0-mini-标准-N13',true,'same-alias-elsewhere',1,now(),null),
 ('old-model','CHANNEL_000043','old-model',true,'old-model',1,now(),null);
INSERT INTO channel_model_price_tiers VALUES ('PTIER_N13_our','MODEL_N13_our',true),('other-tier','unrelated-model',true);
INSERT INTO model_channels VALUES ('CHANNEL_000043','["old-model","new-model"]',now()),('another-channel','["same-alias-elsewhere"]',now());
INSERT INTO tasks VALUES ('accepted-before-recovery',58,'IN_PROGRESS');
INSERT INTO options VALUES ('billing_setting.billing_expr','{"old-model":"old-price","new-model":"new-price","concurrent-other":"other-price"}');
INSERT INTO task_plugins VALUES ('n13-video','candidate',true);
"""
state_sql="""select json_build_object(
 'channels',(select json_agg(c order by id) from channels c),
 'abilities',(select json_agg(a order by channel_id) from abilities a),
 'canvas',(select json_agg(c order by id) from channel_models c),
 'tiers',(select json_agg(t order by id) from channel_model_price_tiers t),
 'parents',(select json_agg(p order by id) from model_channels p),
 'tasks',(select json_agg(t order by task_id) from tasks t),
 'options',(select json_agg(o order by key) from options o),
 'plugins',(select json_agg(p order by key) from task_plugins p));"""

def state():return json.loads(query(state_sql).stdout)

baseline=production_identity();created=False;cases=[]
try:
    p=run(['docker','run','-d','--name',name,'--network','none','--memory','256m','--cpus','0.5',
           '--tmpfs','/var/lib/postgresql/data:rw,noexec,nosuid,size=160m',
           '-e','POSTGRES_USER=fixture','-e','POSTGRES_DB=fixture','-e','POSTGRES_PASSWORD=isolated-only','postgres:15'])
    assert p.returncode==0,p.stderr;created=True
    info=json.loads(run(['docker','inspect',name]).stdout)[0]
    assert info['HostConfig']['NetworkMode']=='none' and not info['HostConfig']['PortBindings']
    assert all(m['Type']!='bind' for m in info['Mounts'])
    for _ in range(40):
        if query('select 1;',False).returncode==0:break
        time.sleep(.5)
    else:raise RuntimeError('temporary PostgreSQL readiness timed out')
    version=query('show server_version;').stdout.strip()
    query(setup);before=state()
    query(QUERIES['newapi']);query(QUERIES['canvas']);after=state()
    assert next(c for c in after['channels'] if c['id']==58)['status']==2
    assert not next(a for a in after['abilities'] if a['channel_id']==58)['enabled']
    assert not next(m for m in after['canvas'] if m['id']=='MODEL_N13_our')['enabled']
    assert not next(t for t in after['tiers'] if t['id']=='PTIER_N13_our')['enabled']
    for key,field,excluded in [('channels','id',58),('abilities','channel_id',58),('canvas','id','MODEL_N13_our'),('tiers','id','PTIER_N13_our')]:
        assert [x for x in before[key] if x[field]!=excluded]==[x for x in after[key] if x[field]!=excluded]
    assert next(p for p in after['parents'] if p['id']=='another-channel')==next(p for p in before['parents'] if p['id']=='another-channel')
    assert json.loads(next(p for p in after['parents'] if p['id']=='CHANNEL_000043')['models_json'])==['old-model']
    for key in ['tasks','options','plugins']:assert after[key]==before[key]
    cases.append('only owned routes disabled; same-alias other channel, accepted task, price and plugin retained')
    query(QUERIES['newapi']);query(QUERIES['canvas']);again=state()
    for key in ['channels','abilities','canvas','tiers','tasks','options','plugins']:assert again[key]==after[key]
    cases.append('repeated recovery is safe')
    query(setup);query("UPDATE channels SET remark='changed owner' WHERE id=58;")
    before=state();failed=query(QUERIES['newapi'],False)
    assert failed.returncode and 'ownership changed' in failed.stderr and state()==before
    cases.append('channel ownership mismatch aborts entire transaction')
    query(setup);query("UPDATE channel_models SET channel_id='another owner' WHERE id='MODEL_N13_our';")
    before=state();failed=query(QUERIES['canvas'],False)
    assert failed.returncode and 'ownership changed' in failed.stderr and state()==before
    cases.append('canvas ownership mismatch aborts entire transaction')
    query(setup);query("UPDATE channel_model_price_tiers SET channel_model_id='unrelated-model' WHERE id='PTIER_N13_our';")
    before=state();failed=query(QUERIES['canvas'],False)
    assert failed.returncode and 'ownership changed' in failed.stderr and state()==before
    cases.append('tier ownership mismatch aborts entire transaction')
    query(setup);query('DELETE FROM abilities WHERE channel_id=58;DELETE FROM channels WHERE id=58;DELETE FROM channel_model_price_tiers WHERE id=\'PTIER_N13_our\';DELETE FROM channel_models WHERE id=\'MODEL_N13_our\';')
    query(QUERIES['newapi']);query(QUERIES['canvas'])
    cases.append('uncommitted phases are safe no-ops')
    result={'passed':True,'postgres_version':version,'cases':cases,'sql_sha256':hashlib.sha256((PACKAGE/'recovery-sql-fixture.json').read_bytes()).hexdigest(),'synthetic_only':True}
finally:
    if created:run(['docker','rm','-fv',name])
    assert production_identity()==baseline,'production container changed during isolation'
result['production_unchanged']=True
(PACKAGE/'recovery-postgres-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
print(json.dumps(result,ensure_ascii=False))
