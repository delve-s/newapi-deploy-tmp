import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile(new URL('./release.json', import.meta.url), 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');
const sourceURL = 'https://supplier-canary.invalid/video?signature=test';
for (const entry of manifest.plugins) {
  const source = await readFile(new URL(`./${entry.key}.mjs`, import.meta.url), 'utf8');
  const plugin = await import(new URL(`./${entry.key}.mjs`, import.meta.url));
  const render = data => plugin.protocols.openai_video.render({}, { task_id: 'task_public', status: 'SUCCESS', data });
  test(`${entry.key}: public output hides supplier data without changing the task`, () => {
    for (const [status, expected] of [['SUCCESS', 'completed'], ['FAILURE', 'failed'], ['IN_PROGRESS', 'in_progress']]) {
      const task = { task_id: 'task_public', status, fail_reason: sourceURL, data: {
        url: sourceURL, metadata: { url: sourceURL }, model: 'supplier-canary', fee: 100,
        usage: { total_tokens: 20, supplier: sourceURL }, seconds: '8',
      } };
      const original = JSON.stringify(task);
      const out = plugin.protocols.openai_video.render({}, task);
      assert.equal(out.id, task.task_id);
      assert.equal(out.status, expected);
      assert.ok(!JSON.stringify(out).includes('supplier-canary'));
      assert.equal(out.url, undefined);
      assert.equal(out.metadata, undefined);
      assert.equal(out.fee, undefined);
      if (status === 'FAILURE') assert.ok(out.error?.message);
      if (status === 'SUCCESS') assert.deepEqual(out.usage, { total_tokens: 20 });
      assert.equal(JSON.stringify(task), original);
    }
  });
  test(`${entry.key}: numeric specifications retain their original JSON types`, () => {
    for (const value of [8, 0, 8.5, '8', '0', '8.5', '08', '1e1', ' 8 ', '+8']) {
      const out = render({ seconds: value, duration: value });
      assert.equal(out.seconds, value);
      assert.equal(out.duration, value);
    }
  });
  test(`${entry.key}: invalid specifications cannot carry arbitrary supplier text`, () => {
    for (const value of [true, false, null, '', ' ', '-1', -1, Infinity, NaN, sourceURL, { value: 8 }, [8]]) {
      const out = render({ seconds: value, duration: value });
      assert.equal(out.seconds, undefined);
      assert.equal(out.duration, undefined);
    }
  });
  test(`${entry.key}: driver hooks and plugin metadata retain the deployed contract`, () => {
    assert.equal(digest(source), entry.sha256);
    assert.equal(plugin.meta.version, entry.version);
    const meta = structuredClone(plugin.meta);
    delete meta.version;
    assert.equal(digest(JSON.stringify(meta)), entry.metadata_sha256);
    for (const [name, hash] of Object.entries(entry.hooks_sha256)) {
      const hook = name.startsWith('protocols.')
        ? name.split('.').slice(1).reduce((current, key) => current[key], plugin.protocols)
        : plugin[name];
      assert.equal(digest(String(hook)), hash, `${name} changed`);
    }
  });
}
