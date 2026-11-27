"""Run the exact service regression binary against three fresh isolated stores."""
import json
import os
import pathlib
import secrets
import subprocess
import sys
import time

os.umask(0o077)
root=pathlib.Path(sys.argv[1]).resolve()
name='n16-db-'+secrets.token_hex(6)
data=root/name
data.mkdir(mode=0o700)
password=secrets.token_hex(24)
network=False
containers=[]


def run(args,timeout=45):
    p=subprocess.run(args,capture_output=True,text=True,timeout=timeout)
    if p.returncode:
        (data/'restricted-error.log').write_text(p.stdout+p.stderr)
        raise RuntimeError('isolated matrix command failed; restricted diagnostic retained')
    return p.stdout


try:
    run(['docker','network','create','--internal',name]);network=True
    for suffix,image,env in [
        ('pg','postgres:15',['POSTGRES_PASSWORD='+password,'POSTGRES_DB=n16_test']),
        ('my','mysql:8.0',['MYSQL_ROOT_PASSWORD='+password,'MYSQL_DATABASE=n16_test'])
    ]:
        cn=name+'-'+suffix
        args=['docker','run','-d','--name',cn,'--network',name,'--tmpfs','/var/lib/postgresql/data:rw' if suffix=='pg' else '/var/lib/mysql:rw']
        for value in env:args+=['-e',value]
        run(args+[image]);containers.append(cn)
    ready={}
    deadline=time.monotonic()+150
    while len(ready)<2:
        for suffix,cmd in [('pg',['pg_isready','-U','postgres']),('my',['mysql','--protocol=TCP','-h','127.0.0.1','-u','root','-p'+password,'-Nse','SELECT 1'])]:
            if suffix in ready:continue
            p=subprocess.run(['docker','exec',name+'-'+suffix]+cmd,capture_output=True)
            if p.returncode==0:ready[suffix]=True
        if time.monotonic()>deadline:raise RuntimeError('fresh database readiness timed out')
        time.sleep(1)
    config=[{'Driver':'sqlite','DSN':'/matrix/probe.db'},
            {'Driver':'postgres','DSN':'host='+name+'-pg user=postgres password='+password+' dbname=n16_test port=5432 sslmode=disable'},
            {'Driver':'mysql','DSN':'root:'+password+'@tcp('+name+'-my:3306)/n16_test?charset=utf8mb4&parseTime=True&loc=Local'}]
    (data/'connections.json').write_text(json.dumps(config))
    live=json.loads(run(['docker','inspect','new-api']))[0]
    result=run(['docker','run','--rm','--network',name,'-e','N16_TEST_DATABASES=/matrix/connections.json','-v',str(data)+':/matrix:rw','-v',str(root/'service-check')+':/service-check:ro','--entrypoint','/service-check',live['Image'],'-test.run','^TestBillingHoldDatabaseMatrix$','-test.v'],timeout=120)
    (data/'matrix.log').write_text(result)
    assert '--- PASS: TestBillingHoldDatabaseMatrix' in result
    report={'passed':True,'engines':['SQLite','PostgreSQL15','MySQL8'],'fresh_databases':True,'production_changed':False,'log':str(data/'matrix.log')}
    (root/'database-matrix-result.json').write_text(json.dumps(report,indent=2))
    print(json.dumps(report))
finally:
    for cn in reversed(containers):subprocess.run(['docker','rm','-f',cn],capture_output=True)
    if network:subprocess.run(['docker','network','rm',name],capture_output=True)
