"""Build the canvas-side transport package; media preparation stays in NewAPI.

The package contains public gateway fields only and never supplier credentials.
"""
import json
import pathlib
import sys
import zipfile


def ref(path):
    return {'$ref': path}


def media(field, kind, role):
    return {'$map': {'from': {'$sortByOrder': ref('request.' + field)}, 'as': 'media', 'in': {
        'type': kind + '_url', 'role': {'$coalesce': [ref('media.role'), role]},
        kind + '_url': {'url': ref('media.value')},
    }}}


def manifest():
    return {
        'apiVersion': 'yingce.plugin/v2', 'id': 'n16-video', 'name': 'N16 Seedance 视频',
        'version': '1.0.1', 'author': 'DelveSoul', 'enabled': True,
        'description': '通过统一视频接口调用N16；素材审核由中转处理，按实际视频Token计费',
        'permissions': ['generation.run', 'media.read'],
        'configuration': {'fields': [{'name': 'apiKey', 'type': 'secret', 'label': 'API Key', 'required': True}]},
        'contributes': {'providers': [{
            'id': 'n16-video', 'label': 'N16 Seedance 视频', 'capabilities': ['video'],
            'scopes': ['admin.system-channel', 'user.custom-channel', 'canvas', 'creation', 'agent'],
            'baseUrl': 'https://www.delvesoul.com', 'requiresPublicMediaUrls': True,
            'videoReferences': {'layout': 'content', 'token': '参考图{n}'},
            'auth': {'type': 'bearer', 'field': 'apiKey'},
            'parameters': [
                {'name': 'model', 'type': 'string', 'required': True, 'mapping': 'model', 'description': '视频模型ID'},
                {'name': 'prompt', 'type': 'string', 'required': True, 'mapping': 'prompt/content/input', 'description': '视频提示词'},
                *[{'name': f, 'type': 'media[]', 'mapping': m, 'description': d} for f, m, d in [
                    ('images', 'first/last/reference image', '参考图片或首尾帧'),
                    ('videos', 'reference video', '参考视频'), ('audios', 'reference audio/voice', '参考音频')]],
                {'name': 'duration', 'type': 'integer', 'mapping': 'duration/seconds', 'description': '生成时长'},
                {'name': 'aspectRatio', 'type': 'string', 'mapping': 'ratio/aspect_ratio/size', 'description': '输出画幅'},
                {'name': 'resolution', 'type': 'string', 'mapping': 'resolution', 'description': '输出分辨率'},
                {'name': 'generateAudio', 'type': 'boolean', 'mapping': 'generate_audio', 'description': '生成音轨开关'},
            ],
            'create': {'method': 'POST', 'path': '/v1/videos', 'originPath': True, 'contentType': 'application/json', 'body': {
                'model': ref('request.model'),
                'content': {'$concatArrays': [
                    [{'type': 'text', 'text': ref('request.prompt')}],
                    media('images', 'image', 'reference_image'),
                    media('videos', 'video', 'reference_video'),
                    media('audios', 'audio', 'reference_audio'),
                ]},
                'duration': {'$omitEmpty': ref('request.duration')},
                'aspect_ratio': {'$omitEmpty': ref('request.aspectRatio')},
                'resolution': {'$omitEmpty': ref('request.resolution')},
                'generate_audio': ref('request.generateAudio'),
            }},
            'poll': {'method': 'GET', 'path': '/v1/videos/{{taskId}}', 'originPath': True},
            'result': {'method': 'GET', 'path': '/v1/videos/{{taskId}}/content', 'originPath': True,
                       'headers': {'Accept': 'video/mp4'}},
            'response': {
                'taskId': {'$coalesce': [ref('response.id'), ref('taskId')]},
                'status': ref('response.status'), 'usage': ref('response.usage'),
                'videos': ref('response.url'),
                'message': {'$if': {'condition': {'$eq': [ref('response.status'), 'failed']},
                                   'then': '视频生成失败，请检查素材或联系管理员并提供任务编号', 'else': ''}},
                'errorPaths': ['error.code'], 'resultEphemeral': True,
            },
        }]},
    }


def main():
    target = pathlib.Path(sys.argv[1])
    target.mkdir(parents=True, exist_ok=True)
    value = manifest()
    raw = json.dumps(value, ensure_ascii=False, indent=2)
    (target / 'manifest.json').write_text(raw, encoding='utf-8')
    text = '# N16 视频协议\n\n调用统一 /v1/videos 接口，保留首尾帧、参考图、视频、音频及音轨开关。\n素材由中转统一上传并审核，画布不再次上传素材库。查询读取实际Token用量，优先读取成功结果地址，由画布下载持久化；保留鉴权内容接口作为结果端点。\n不包含供应商地址、采购价或密钥。\n'
    with zipfile.ZipFile(target / 'n16-video.yingce-plugin', 'w', zipfile.ZIP_DEFLATED) as package:
        package.writestr('manifest.json', raw)
        package.writestr('README.md', text)
    catalogue = json.loads(pathlib.Path(__file__).with_name('n16-catalog.json').read_text(encoding='utf-8'))
    models = []
    for item in catalogue['models']:
        key = item['model']
        resolutions = list(item['prices_cny_per_million'])
        maximum = 30 if '2.5' in key else 15
        capabilities = {'version': 1, 'video': {
            'references': {'promptMaxChars': 5000, 'minImages': 0, 'maxImages': 9,
                           'maxImageBytes': 30 * 1024 * 1024, 'maxVideos': 3,
                           'maxVideoBytes': 50 * 1024 * 1024, 'maxVideoDurationSeconds': 15,
                           'maxAudios': 3, 'maxAudioBytes': 15 * 1024 * 1024, 'maxAudioDurationSeconds': 15},
            'duration': {'selection': 'range', 'min': 4, 'max': maximum, 'step': 1, 'default': 5},
            'ratios': ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
            'defaultRatio': '16:9', 'resolutions': resolutions, 'defaultResolution': '720p',
            'generateAudio': {'supported': True, 'default': True},
            'watermark': {'supported': False, 'default': False},
            'operations': ['text_to_video', 'image_to_video', 'reference_to_video'],
            'defaultOperation': 'text_to_video',
        }}
        tiers = [{'resolution': resolution, 'billingMode': 'token', 'priceCurrency': 'credits',
                  'outputTokenPriceMicrocredits': round(price['no_reference_video'] * 1000000),
                  'referenceVideoOutputTokenPriceMicrocredits': round(price['with_reference_video'] * 1000000)}
                 for resolution, price in item['prices_cny_per_million'].items()]
        models.append({'modelKey': key, 'providerModelKey': key, 'displayName': key,
                       'protocol': 'n16-video', 'enabled': False, 'priceConfigured': True,
                       'billingMode': 'token', 'priceCurrency': 'credits', 'referenceVideoBilling': True,
                       'tags': [{'text': item['tags'].split(',')[1], 'color': 'blue'}],
                       'description': item['description'], 'capabilityConfig': capabilities, 'priceTiers': tiers})
    # Current production top-ups: CNY10/30/100 buy 10/30/100 credits;
    # defaultMultiplierBasisPoints=10000. Do not apply the discount a second time.
    (target / 'model-drafts.json').write_text(json.dumps({
        'state': 'prepared_not_installed', 'targetGroup': 'video_stable',
        'creditsPerCny': 1, 'defaultMultiplierBasisPoints': 10000, 'models': models,
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'package': str(target / 'n16-video.yingce-plugin'), 'provider': 'n16-video'}))


if __name__ == '__main__':
    main()
