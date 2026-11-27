import importlib.util
import pathlib
import unittest


spec = importlib.util.spec_from_file_location(
    'n16_canvas', pathlib.Path(__file__).with_name('n16-canvas-package.py'))
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)


class CanvasN16Contract(unittest.TestCase):
    def test_success_url_and_measured_usage_reach_canvas(self):
        provider = package.manifest()['contributes']['providers'][0]
        self.assertIn('videos', provider['response'])
        self.assertEqual(provider['response']['videos'], {'$ref': 'response.url'})
        self.assertEqual(provider['response']['usage'], {'$ref': 'response.usage'})
        self.assertTrue(provider['response']['resultEphemeral'])
        self.assertEqual(provider['result']['path'], '/v1/videos/{{taskId}}/content')

    def test_material_preparation_has_one_owner_and_roles_are_preserved(self):
        provider = package.manifest()['contributes']['providers'][0]
        self.assertNotIn('upload', provider)
        self.assertTrue(provider['requiresPublicMediaUrls'])
        self.assertEqual(provider['videoReferences']['layout'], 'content')
        body = provider['create']['body']
        self.assertNotIn('images', body)
        self.assertNotIn('prompt', body)
        self.assertEqual(body['generate_audio'], {'$ref': 'request.generateAudio'})
        media = body['content']['$concatArrays'][1:]
        self.assertEqual([x['$map']['in']['role']['$coalesce'][1] for x in media],
                         ['reference_image', 'reference_video', 'reference_audio'])


if __name__ == '__main__':
    unittest.main()
