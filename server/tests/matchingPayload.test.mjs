import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

test('compact matching keeps large inline photos out of results and serves one protected photo at a time', async t => {
  const image = 'data:image/jpeg;base64,' + 'A'.repeat(1200000);
  const lost = Array.from({ length: 8 }, (_, index) => ({ id: index + 1, image, photo_key: 'fixture-photo', description: 'wallet', text_embedding: [1, ...Array(767).fill(0)], last_updated: '2026-11-17' }));
  const found = [{ ...lost[0], id: 20 }];
  let fail = false;
  const savedScores = new Map();
  let cacheReads = 0;
  globalThis.matchingPayloadDb = {
    async rpc(name, { changes }) {
      assert.equal(name,'merge_report_scores');
      for (const [key, value] of Object.entries(changes)) savedScores.set(key, { ...savedScores.get(key), ...value });
      return {};
    },
    from(table) { return {
      async upsert() { assert.equal(table,'report_embeddings'); return {}; },
      select(columns) { return {
        async in(column,keys) {
          assert.ok(['report_embeddings','similarity_results'].includes(table));
          cacheReads++;
          return { data: table === 'report_embeddings' ? [] : keys.filter(key => savedScores.has(key))
            .map(feature_key => ({ feature_key,scores:savedScores.get(feature_key) })) };
        },
        eq(field, value) {
    const rows = table === 'lost_items' ? lost : found;
    return {
      eq(column,key) { assert.equal(column,'photo_key'); assert.equal(key,'fixture-photo'); return this; },
      limit: async () => ({ data: rows, error: null }),
      order() { return this; },
      range: async (start, end) => {
        assert.ok(!columns.split(',').includes('image'));
        return { data: rows.slice(start, end + 1), error: null };
      },
      maybeSingle: async () => {
        assert.equal(columns, 'image'); assert.equal(field, 'id');
        return { data: rows.find(row => row.id === value), error: fail ? new Error('Database unavailable') : null };
      },
    };
  } }; } }; } };
  const require = createRequire(import.meta.url);
  const sourceUrl = new URL('../routes/ai.js', import.meta.url);
  const source = readFileSync(sourceUrl, 'utf8').replace(/from '([^']+)'/g, (_, specifier) => `from ${JSON.stringify(
    specifier === '../db.js' ? 'data:text/javascript,export default globalThis.matchingPayloadDb'
      : specifier.startsWith('.') ? new URL(specifier, sourceUrl).href : pathToFileURL(require.resolve(specifier)).href)}`);
  const app = express(); app.use(express.json());
  app.use('/api/ai', (req, res, next) => req.headers.authorization === 'Bearer test-admin' ? next() : res.sendStatus(401));
  app.use('/api/ai', (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { delete globalThis.matchingPayloadDb; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const headers = { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' };
  const response = await fetch(base + '/ai/auto-match', { method: 'POST', headers, body: JSON.stringify({ model: 'e5', compact: true }) });
  assert.equal(response.status, 200);
  const body = await response.text(); assert.ok(Buffer.byteLength(body) < 20000);
  const result = JSON.parse(body); assert.equal(result.matches.length, 8);
  const report = result.matches[0].lost_item;
  assert.equal(report.image, null); assert.match(report.image_endpoint, /^\/ai\/report-photo\/lost\/1\?v=/);
  assert.equal((await fetch(base + report.image_endpoint)).status, 401);
  const photo = await fetch(base + report.image_endpoint, { headers });
  assert.equal(photo.status, 200); assert.equal(photo.headers.get('cache-control'), 'private, no-store');
  assert.equal((await photo.json()).image, image);
  assert.equal((await fetch(base + '/ai/report-photo/users/1', { headers })).status, 400);
  assert.equal((await fetch(base + '/ai/report-photo/lost/999', { headers })).status, 404);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).endsWith('/comparison/embeddings')) return realFetch(url, options);
    const request = JSON.parse(options.body);
    return new Response(JSON.stringify({ model: request.model, items: request.items.map(item => ({ id: item.id, embedding: [1, 0] })) }));
  };
  try {
    const combined = await realFetch(base + '/ai/auto-match', { method: 'POST', headers, body: JSON.stringify({ model: 'combined', compact: true }) });
    assert.equal(combined.status, 200);
    const payload = await combined.text(); assert.ok(Buffer.byteLength(payload) < 20000);
    const data = JSON.parse(payload);
    assert.equal(data.model, 'combined'); assert.equal(data.matches.length, 8);
    assert.equal(data.matches[0].matching_mode, 'combined');
    assert.equal(data.matches[0].image_score, 1); assert.equal(data.matches[0].text_score, 1);
    assert.equal(data.matches[0].image_weight, .6); assert.equal(data.matches[0].text_weight, .4);
    assert.equal(data.matches[0].score, 1);
    assert.equal(data.matches[0].lost_item.image, null);
    assert.ok(savedScores.has('ranking:v1:combined:0.6:0.4'));
    assert.ok(!savedScores.has('ranking:v1:combined'));
    lost[0].location_lost = 'Office';
    cacheReads = 0;
    const repeat = await fetch(base + '/ai/auto-match', { method:'POST', headers, body:JSON.stringify({model:'combined',compact:true}) });
    assert.equal((await repeat.json()).matches[0].lost_item.location,'Office');
    assert.equal(cacheReads,1);
  } finally { globalThis.fetch = realFetch; }
  fail = true;
  assert.equal((await fetch(base + report.image_endpoint, { headers })).status, 503);
});
