import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { matchReportsWithModel } from '../services/reportModelMatching.js';
import { prepareReport } from '../services/embeddingJobs.js';

test('approval is atomic, cache is private and only edited inputs are invalidated', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create schema private;
    create table broadcasts(id serial);
    create function private.broadcast_admin_notification() returns trigger language plpgsql as $$
    begin insert into public.broadcasts default values; return null; end $$;
    create role anon; create role authenticated; create role service_role bypassrls;
    create table users(id int, name text, role text, status text);
    insert into users values (1,'Admin','admin','active'),(2,'Reader','student','active');
    create table activity_logs(action text,details text,user_name text,role text,"timestamp" timestamp);
    create table found_items(id int primary key,status text,last_updated timestamp,description text,image text,text_embedding float8[],image_embedding float8[]);
    create table lost_items(like found_items including all);
    create trigger admin_notification_changed after insert or update or delete on found_items
      for each statement execute function private.broadcast_admin_notification();
    insert into found_items values (1,'pending',now(),'case','photo',array[1],array[2]);
  `);
  await db.exec(readFileSync(new URL('../../supabase/migrations/20261220075402_incremental_matching.sql', import.meta.url), 'utf8'));
  const one = async sql => (await db.query(sql)).rows[0];
  const row = () => one('select * from found_items where id=1');
  await db.exec('truncate broadcasts; update found_items set embedding_due=now()');
  assert.equal((await db.query('select * from broadcasts')).rows.length,0);
  const original = await row();
  assert.equal(original.photo_key.length, 64);
  await assert.rejects(db.exec('select confirm_found_handover(1,2)'), { code: '42501' });
  await db.exec('alter table activity_logs add constraint reject_write check(false)');
  await assert.rejects(db.exec('select confirm_found_handover(1,1)'), { code: '23514' });
  assert.equal((await row()).status,'pending');
  await db.exec('alter table activity_logs drop constraint reject_write');
  assert.equal((await one('select confirm_found_handover(1,1) result')).result.status, 'active');
  assert.equal((await db.query('select * from broadcasts')).rows.length,1);
  assert.equal((await one('select confirm_found_handover(1,1) result')).result, null);
  assert.equal((await db.query('select * from activity_logs')).rows.length, 1);
  assert.deepEqual((await row()).text_embedding, [1]);
  assert.equal((await row()).photo_key, original.photo_key);
  await db.exec("update found_items set description='wallet'");
  assert.equal((await row()).text_embedding, null);
  assert.deepEqual((await row()).image_embedding, [2]);
  await db.exec("update found_items set image='other'");
  assert.notEqual((await row()).photo_key, original.photo_key);
  assert.equal((await row()).image_embedding, null);
  await db.exec(`select merge_report_scores('{"l":{"a":0.3}}'); select merge_report_scores('{"l":{"b":0.5}}')`);
  assert.deepEqual((await one('select scores from similarity_results')).scores, { a:.3,b:.5 });
  await db.exec('set role authenticated');
  await assert.rejects(db.exec('select * from report_embeddings'), { code:'42501' });
  await assert.rejects(db.exec('select confirm_found_handover(1,1)'), { code:'42501' });
});

test('cold restart reuses saved scores, a new photo only scores its own pairs', async () => {
  const vectors = new Map(), scores = new Map();
  let photos = 0, writes = 0, ai = 0;
  const persistent = {
    features: async keys => new Map(keys.map(key => [key, vectors.get(key)])),
    scores: async () => scores,
    async saveFeatures(rows) { for (const row of rows) vectors.set(row.key, Array.from(row.vector)); },
    async saveScores(delta) {
      for (const [key, value] of Object.entries(delta)) {
        writes += Object.keys(value).length;
        scores.set(key, { ...scores.get(key), ...value });
      }
    },
  };
  const report = id => ({ id, photo_key: String(id), loadPhoto: async () => { photos++; return 'data:image/png;base64,AAAA'; } });
  const lost = [report(1),report(2)], found = [report(3),report(4)];
  const run = () => matchReportsWithModel(lost, found, 'clip', { persistent, featureCache: new Map(),
    fetchAi: async (_, req) => {
      const { items, model } = JSON.parse(req.body);
      ai += items.length;
      return Response.json({ model, items: items.map(({ id }) => ({ id, embedding:[1,2] })) });
    },
  });
  assert.equal((await run()).pairs.length, 4);
  assert.deepEqual([photos,ai,writes],[4,4,4]);
  lost[0].last_updated = 'status only';
  assert.equal((await run()).pairs.length,4);
  assert.deepEqual([photos,ai,writes],[4,4,4]);
  found.push(report(5));
  assert.equal((await run()).pairs.length,6);
  assert.deepEqual([photos,ai,writes],[5,5,6]);
});

test('photo-free uploads finish once and failed text preparation schedules a retry', async () => {
  let saved, lease;
  const client = { from: () => ({
    update(data) { if (Object.keys(data).length === 1 && data.embedding_due && !lease) lease = data.embedding_due; else saved = data; return this; },
    eq(field,value) { if (field === 'embedding_due') assert.equal(value, lease); return this; },
    lte() { return this; }, select() { return this; },
    maybeSingle: async () => ({data:{id:1,description:'keys'}}),
  }) };
  await prepareReport(client,'lost_items',1,async () => Response.json({ embedding:Array(768).fill(1) }));
  assert.equal(saved.embedding_due,null);
  assert.equal(saved.text_embedding.length,768);
  lease = null;
  await assert.rejects(prepareReport(client,'lost_items',1,async () => new Response(null,{status:503})));
  assert.ok(Date.parse(saved.embedding_due)>Date.now());
});
