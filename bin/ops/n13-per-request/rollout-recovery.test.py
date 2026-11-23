"""Offline regression tests. Never execute docker or connect a database."""
import ast
import contextlib
import io
import json
import pathlib
import re
import sqlite3
import tempfile
import unittest
from types import SimpleNamespace

ROOT = '/opt/proxy/newapi/ops-backups/n13-request-rollout-fixture'
ALIAS = 'Seedance2.0-mini-标准-N13'
PLAN = {'version': 1, 'channel_id': 58, 'channel_marker': 'N13 rollout n13-request-rollout-fixture',
        'canvas_channel_id': 'CHANNEL_000043', 'source_hash': 'candidate',
        'canvas_models': [{'id': 'MODEL_N13_our', 'alias': ALIAS,
                           'tiers': [{'id': 'PTIER_N13_our', 'resolution': '720p'}]}]}


def load_functions():
    source = pathlib.Path(__file__).with_name('rollout-per-request.py')
    tree = ast.parse(source.read_text(encoding='utf-8'))
    definitions = [node for node in tree.body if isinstance(node, (ast.Import, ast.ImportFrom, ast.FunctionDef))]
    ns = {'__name__': 'offline_rollout', 'HASH': 'candidate', 'ALIASES': [ALIAS], 'KEYS': ['billing_setting.billing_expr']}
    exec(compile(ast.Module(body=definitions, type_ignores=[]), str(source), 'exec'), ns)
    return ns


class RecoveryTests(unittest.TestCase):
    def run_recovery(self, progress, plan=None, fail_phase=None):
        files = {ROOT + '/recovery-plan.json': json.dumps(plan or PLAN),
                 ROOT + '/before-newapi.json': json.dumps({'plugins': [{'id': 39, 'active': True, 'source_hash': 'old'}], 'existing_channels': [{'id': 57}]}),
                 ROOT + '/before-canvas.json': json.dumps({'models': [{'id': 'old-model'}], 'tiers': [{'id': 'old-tier'}]}),
                 ROOT + '/progress.json': json.dumps(progress)}

        class FakePath:
            def __init__(self, value): self.value = pathlib.PurePosixPath(str(value))
            def resolve(self): return self
            def __str__(self): return str(self.value)
            def __truediv__(self, value): return FakePath(self.value / value)
            def __eq__(self, other): return self.value == other.value
            @property
            def parent(self): return FakePath(self.value.parent)
            @property
            def name(self): return self.value.name
            def exists(self): return str(self) in files
            def read_text(self, **_): return files[str(self)]

        ns = load_functions()
        calls = []
        self.calls = calls
        def database(sql, canvas=False):
            calls.append((sql, canvas))
            if fail_phase == ('canvas' if canvas else 'newapi'):
                raise OSError('simulated lost database confirmation')
        ns.update(pathlib=SimpleNamespace(Path=FakePath),
                  read=lambda *_: {'n': 0},
                  canvas_snap=lambda: {'parent': {'models_json': json.dumps([ALIAS])}},
                  snap=lambda: {'plugins': [{'active': True, 'source_hash': 'candidate'}], 'options': [{'key': 'billing_setting.billing_expr', 'value': '{}'}]},
                  db=database,
                  sync=lambda topics: calls.append(('sync:' + ','.join(topics), None)),
                  write_journal=lambda *_: None)
        with contextlib.redirect_stdout(io.StringIO()):
            ns['rollback'](ROOT)
        return calls

    def test_recovery_keeps_records_and_quarantines_only_owned_canvas_ids(self):
        calls = self.run_recovery({'stage': 'canvas_configured', 'channel_id': 58})
        canvas_sql = next(sql for sql, canvas in calls if canvas)
        self.assertNotIn('DELETE FROM', canvas_sql)
        self.assertIn('MODEL_N13_our'.encode().hex(), canvas_sql)
        self.assertIn('PTIER_N13_our'.encode().hex(), canvas_sql)
        translated = re.sub(r"convert_from\(decode\('([0-9a-f]+)','hex'\),'UTF8'\)",
                            lambda m: "'" + bytes.fromhex(m[1]).decode().replace("'", "''") + "'", canvas_sql)
        statement = re.search(r'UPDATE channel_models SET enabled=false[^;]*;', translated)
        self.assertIsNotNone(statement)
        with contextlib.closing(sqlite3.connect(':memory:')) as db:
            db.execute('CREATE TABLE channel_models(id TEXT, channel_id TEXT, provider_model_key TEXT, enabled BOOLEAN)')
            db.executemany('INSERT INTO channel_models VALUES (?,?,?,true)', [
                ('MODEL_N13_our', 'CHANNEL_000043', ALIAS),
                ('unrelated-model', 'another-channel', ALIAS)])
            db.execute(statement[0])
            self.assertEqual(db.execute("SELECT enabled FROM channel_models WHERE id='MODEL_N13_our'").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT enabled FROM channel_models WHERE id='unrelated-model'").fetchone()[0], 1)

    def test_commit_confirmation_loss_recovers_from_plan_without_progress_channel_id(self):
        calls = self.run_recovery({'stage': 'plugin_loaded'})
        sql = '\n'.join(sql for sql, canvas in calls if canvas is False)
        self.assertIn('UPDATE channels SET status=2', sql)
        self.assertIn('id=58', sql)
        self.assertNotIn('UPDATE task_plugins', sql)
        self.assertNotIn('DELETE FROM', sql)
        self.assertNotIn('UPDATE options', sql)

    def test_canvas_commit_confirmation_loss_uses_prepared_ids(self):
        calls = self.run_recovery({'stage': 'newapi_verified', 'channel_id': 58})
        canvas_sql = next(sql for sql, canvas in calls if canvas)
        self.assertIn('MODEL_N13_our'.encode().hex(), canvas_sql)
        self.assertIn('enabled=false', canvas_sql)

    def test_existing_identity_in_plan_refuses_recovery_before_database_write(self):
        plan=json.loads(json.dumps(PLAN));plan['canvas_models'][0]['id']='old-model'
        with self.assertRaisesRegex(AssertionError,'existed before'):
            self.run_recovery({},plan=plan)
        self.assertEqual(self.calls,[])

    def test_wrong_rollout_marker_refuses_recovery_before_database_write(self):
        plan=json.loads(json.dumps(PLAN));plan['channel_marker']='another-rollout'
        with self.assertRaisesRegex(AssertionError,'marker mismatch'):
            self.run_recovery({},plan=plan)
        self.assertEqual(self.calls,[])

    def test_database_confirmation_failure_still_attempts_runtime_sync(self):
        for phase in ['newapi','canvas']:
            with self.subTest(phase=phase):
                with self.assertRaisesRegex(OSError,'lost database confirmation'):
                    self.run_recovery({},fail_phase=phase)
                self.assertTrue(self.calls[-1][0].startswith('sync:'))
                self.assertFalse(any('UPDATE task_plugins' in sql for sql,_ in self.calls))

    def test_postgres_fixture_matches_the_current_recovery_function(self):
        calls=self.run_recovery({'stage':'plugin_loaded'})
        expected={'newapi':next(sql for sql,canvas in calls if canvas is False),
                  'canvas':next(sql for sql,canvas in calls if canvas is True)}
        actual=json.loads(pathlib.Path(__file__).with_name('recovery-sql-fixture.json').read_text(encoding='utf-8'))
        self.assertEqual(actual,expected)

    def test_journal_atomic_replace_preserves_previous_valid_json_on_failure(self):
        ns = load_functions()
        self.assertTrue(callable(ns.get('write_journal')), 'durable journal writer missing')
        with tempfile.TemporaryDirectory() as directory:
            target = pathlib.Path(directory) / 'state.json'
            ns['write_journal'](target, {'stage': 'prepared'})
            original_replace = ns['os'].replace
            try:
                ns['os'].replace = lambda *_: (_ for _ in ()).throw(OSError('simulated disk failure'))
                with self.assertRaises(OSError): ns['write_journal'](target, {'stage': 'committed'})
            finally:
                ns['os'].replace = original_replace
            self.assertEqual(json.loads(target.read_text()), {'stage': 'prepared'})


if __name__ == '__main__': unittest.main(verbosity=2)
