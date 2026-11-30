"""Build a public-only canvas transport package using existing host contracts."""
import json,pathlib,sys,zipfile

def ref(path):return {'$ref':path}
def media(field,kind,role):
    return {'$map':{'from':{'$sortByOrder':ref('request.'+field)},'as':'media','in':{
        'type':kind+'_url','role':{'$coalesce':[ref('media.role'),role]},kind+'_url':{'url':ref('media.value')},
    }}}
def manifest():
    return {'apiVersion':'yingce.plugin/v2','id':'n17-video','name':'N17 Seedance 视频','version':'1.0.0','author':'DelveSoul','enabled':True,
      'description':'通过本站统一视频接口调用N17，按生成时长计费','permissions':['generation.run','media.read'],
      'configuration':{'fields':[{'name':'apiKey','type':'secret','label':'API Key','required':True}]},
      'contributes':{'providers':[{'id':'n17-video','label':'N17 Seedance 视频','capabilities':['video'],
        'scopes':['admin.system-channel','user.custom-channel','canvas','creation','agent'],'baseUrl':'https://www.delvesoul.com',
        'requiresPublicMediaUrls':True,'videoReferences':{'layout':'content','token':'@图{n}'},'auth':{'type':'bearer','field':'apiKey'},
        'parameters':[
          {'name':'model','type':'string','required':True,'mapping':'model','description':'视频模型ID'},
          {'name':'prompt','type':'string','required':True,'mapping':'prompt/content/input','description':'视频提示词'},
          *[{'name':f,'type':'media[]','mapping':m,'description':d} for f,m,d in [('images','first/last/reference image','参考图片或首尾帧'),('videos','reference video','参考视频'),('audios','reference audio/voice','参考音频')]],
          {'name':'duration','type':'integer','mapping':'duration/seconds','description':'生成时长'},
          {'name':'aspectRatio','type':'string','mapping':'ratio/aspect_ratio/size','description':'输出画幅'},
          {'name':'resolution','type':'string','mapping':'resolution','description':'输出分辨率'}],
        'create':{'method':'POST','path':'/v1/videos','originPath':True,'contentType':'application/json','body':{
          'model':ref('request.model'),'content':{'$concatArrays':[[{'type':'text','text':ref('request.prompt')}],media('images','image','reference_image'),media('videos','video','reference_video'),media('audios','audio','reference_audio')]},
          'duration':{'$omitEmpty':ref('request.duration')},'aspect_ratio':{'$omitEmpty':ref('request.aspectRatio')},'resolution':{'$omitEmpty':ref('request.resolution')}}},
        'poll':{'method':'GET','path':'/v1/videos/{{taskId}}','originPath':True},
        'result':{'method':'GET','path':'/v1/videos/{{taskId}}/content','originPath':True,'headers':{'Accept':'video/mp4'}},
        'response':{'taskId':{'$coalesce':[ref('response.id'),ref('taskId')]},'status':ref('response.status'),
          'message':{'$if':{'condition':{'$eq':[ref('response.status'),'failed']},'then':'视频生成失败，请检查素材或联系管理员并提供任务编号','else':''}},
          'errorPaths':['error.code'],'resultEphemeral':True}}]}}
def main():
    out=pathlib.Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
    raw=json.dumps(manifest(),ensure_ascii=False,indent=2)
    (out/'manifest.json').write_text(raw,encoding='utf-8')
    with zipfile.ZipFile(out/'n17-video.yingce-plugin','w',zipfile.ZIP_DEFLATED) as z:
        entry=zipfile.ZipInfo('manifest.json',(2026,11,30,0,0,0));entry.compress_type=zipfile.ZIP_DEFLATED;z.writestr(entry,raw)
    print(json.dumps({'package':str(out/'n17-video.yingce-plugin'),'provider':'n17-video'}))
if __name__=='__main__':main()
