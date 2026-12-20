import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createEmailAuthService } from '../services/emailAuth.js';
import { createGoogleAuthService } from '../services/googleAuth.js';
import { createGoogleAuthRouter } from '../routes/googleAuth.js';
import { createEmailAuthRouter } from '../routes/emailAuth.js';
import { createAuthRouter } from '../routes/auth.js';
import { createProductionAccess } from '../services/productionAccess.js';
import { createRecoveryFeedbackService } from '../services/recoveryFeedback.js';
import { createAuthEmailSender, authEmailTemplate } from '../services/authEmail.js';
import { requestGoogleAuth } from '../../mobile/src/services/googleAuth.mjs';
import { requestEmailAuth } from '../../mobile/src/services/emailAuth.mjs';

const migration = readFileSync(new URL('../../supabase/migrations/20261210010000_mobile_email_auth.sql', import.meta.url), 'utf8');
const secret = 'isolated-email-auth-test-session-secret';
const identity = { sub: 'verified-google-subject', email: 'student@dnsc.edu.ph', hd: 'dnsc.edu.ph', email_verified: true };
const fields = { google_id_token: 'google-proof', name: 'Test Student', student_id: '2026-TEST', department: 'IC', gender: 'Female', phone: '', password: 'original-password' };
async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
  const schema = readFileSync(new URL('../../supabase-schema.sql', import.meta.url), 'utf8');
  for (const table of ['users','activity_logs']) await db.exec(`CREATE TABLE ${table} (${schema.split('CREATE TABLE IF NOT EXISTS ' + table + ' (')[1].split(');')[0]});`);
  await db.exec('GRANT USAGE ON SCHEMA public TO service_role,anon,authenticated; GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;');
  await db.exec(migration);
  const client = { from(table) {
    assert.ok(['users','auth_email_codes'].includes(table));
    let updates, filters = [], single = false;
    const q = { select() { return q; }, update(row) { updates = row; return q; }, eq(key,value) { filters.push([key,value]); return q; },
      single() { single = true; return q; }, maybeSingle() { single = true; return q; }, async then(resolve,reject) {
        try {
          const params = [], bind = value => { params.push(value); return '$' + params.length; };
          const identifier = value => { assert.match(value,/^[a-z_]+$/); return '"' + value + '"'; };
          let sql = updates ? `UPDATE ${identifier(table)} SET ` + Object.entries(updates).map(([key,value]) => identifier(key) + '=' + bind(value)).join(',') : `SELECT * FROM ${identifier(table)}`;
          if (filters.length) sql += ' WHERE ' + filters.map(([key,value]) => identifier(key) + '=' + bind(value)).join(' AND ');
          if (updates) sql += ' RETURNING *';
          const { rows } = await db.query(sql,params);
          resolve({ data: single ? rows[0] || null : rows, error: null });
        } catch(error) { resolve({ data: null, error }); }
      } };
    return q;
  }, async rpc(name, args) {
    const names = name === 'request_auth_email_code' ? ['p_id','p_email','p_purpose','p_code_hash','p_registration','p_user_id'] : ['p_id','p_purpose','p_code_hash','p_password_hash'];
    assert.ok(['request_auth_email_code','consume_auth_email_code'].includes(name));
    try {
      const result = await db.transaction(async tx => {
        await tx.exec('SET LOCAL ROLE service_role');
        return tx.query(`SELECT public.${name}(${names.map((_,i) => '$' + (i+1)).join(',')}) AS result`, names.map(key => key === 'p_registration' && args[key] ? JSON.stringify(args[key]) : args[key]));
      });
      return { data: result.rows[0].result, error: null };
    } catch(error) { return { data: null, error }; }
  } };
  const emails = [], mail = { fail: false };
  const service = createEmailAuthService({ client, jwtSecret: secret, sendEmail: async email => { if (mail.fail) throw Error('private SMTP failure'); emails.push(email); } });
  const google = createGoogleAuthService({ client, jwtSecret: secret, emailAuth: service, clientId: 'test-google-client', verifyIdToken: async () => ({ getPayload: () => identity }) });
  const app = express(); app.use(express.json());
  app.use('/api/auth', createGoogleAuthRouter(() => google), createEmailAuthRouter(() => service), createAuthRouter({ client, jwtSecret: secret }));
  app.use('/api',createProductionAccess(client, { jwtSecret: secret }));
  app.get('/api/mobile/data/users', (_req,res) => res.json({ ok: true }));
  const server = app.listen(0,'127.0.0.1'); await new Promise(resolve => server.once('listening',resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  return { db,client,service,google,emails,mail,base,
    post: (path,body) => fetch(base+'/auth/'+path,{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body) }),
    age: () => db.exec("UPDATE auth_email_codes SET sent_at=now()-interval '61 seconds'") };
}

test('actual HTTP signup creates no account/session until a delivered email code is consumed exactly once', async t => {
  const f = await fixture(t);
  const challenge = await requestGoogleAuth(f.base,'google/signup',{...fields,email:'attacker@example.com',role:'admin'});
  assert.equal(challenge.verificationRequired,true); assert.equal(challenge.email,identity.email); assert.equal(challenge.token,undefined);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM users')).rows[0].n,0);
  const row = (await f.db.query('SELECT * FROM auth_email_codes')).rows[0];
  assert.notEqual(row.code_hash,f.emails[0].code); assert.equal(await bcrypt.compare(fields.password,row.registration.password),true);
  assert.match(row.code_hash,/^[a-f0-9]{64}$/);
  const body = { challenge_id:challenge.challenge_id,code:f.emails[0].code };
  const results = await Promise.all([requestEmailAuth(f.base,'verify',body),requestEmailAuth(f.base,'verify',body)]);
  const session = results.find(result => result.token);
  assert.equal(results.filter(result => result.token).length,1);
  assert.equal(session.user.role,'student'); assert.equal(session.user.password,undefined); assert.equal(session.user.google_subject,undefined);
  assert.equal(jwt.verify(session.token,secret).auth_method,'google');
  assert.ok((await f.db.query('SELECT email_verified_at FROM users')).rows[0].email_verified_at);
  assert.equal((await f.db.query('SELECT registration FROM auth_email_codes')).rows[0].registration,null);
  assert.equal((await f.db.query('SELECT action FROM activity_logs')).rows[0].action,'register');
  assert.equal((await requestGoogleAuth(f.base,'google',{google_id_token:'google-proof'})).user.id,session.user.id);
});

test('resends rotate the challenge/code, enforce cooldown and hourly budget across service instances', async t => {
  const f = await fixture(t), first = await f.google.completeSignup(fields);
  const blocked = await f.post('email/resend',{challenge_id:first.challenge_id});
  assert.equal(blocked.status,429); assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  let challenge = first;
  for (let i=0;i<4;i++) { await f.age(); challenge = await f.service.resend({challenge_id:challenge.challenge_id}); }
  assert.notEqual(challenge.challenge_id,first.challenge_id);
  await assert.rejects(f.service.verifyRegistration({challenge_id:first.challenge_id,code:f.emails[0].code}),e=>e.status===400);
  await f.age(); await assert.rejects(f.google.completeSignup(fields),e=>e.status===429 && e.retryAfter > 60);
});

test('wrong, expired, cross-purpose, and five-times-guessed codes cannot verify a registration', async t => {
  const f = await fixture(t), challenge = await f.google.completeSignup(fields), code = f.emails[0].code;
  for (let i=0;i<5;i++) await assert.rejects(f.service.verifyRegistration({challenge_id:challenge.challenge_id,code:code==='000000'?'111111':'000000'}),e=>e.status===400);
  await assert.rejects(f.service.verifyRegistration({challenge_id:challenge.challenge_id,code}),e=>e.status===400);
  await f.age(); const fresh = await f.service.resend({challenge_id:challenge.challenge_id});
  await assert.rejects(f.service.resetPassword({challenge_id:fresh.challenge_id,code:f.emails.at(-1).code,password:'replacement-password'}),e=>e.status===400);
  await f.db.exec("UPDATE auth_email_codes SET expires_at=now()-interval '1 second'");
  await assert.rejects(f.service.verifyRegistration({challenge_id:fresh.challenge_id,code:f.emails.at(-1).code}),e=>e.status===400);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM users')).rows[0].n,0);
});

test('password reset changes only the eligible account and revokes password/Google/legacy sessions', async t => {
  const f = await fixture(t);
  await f.db.query('INSERT INTO users(name,email,password,role,status,google_subject) VALUES($1,$2,$3,$4,$5,$6)', ['Student',identity.email,await bcrypt.hash(fields.password,4),'student','active',identity.sub]);
  const before = await requestGoogleAuth(f.base,'login',{email:identity.email,password:fields.password});
  const google = await requestGoogleAuth(f.base,'google',{google_id_token:'google-proof'});
  const challenge = await requestEmailAuth(f.base,'forgot',{email:' STUDENT@DNSC.EDU.PH '});
  const code = f.emails[0].code;
  await assert.rejects(f.service.resetPassword({challenge_id:challenge.challenge_id,code,password:'short'}),e=>e.status===400);
  const reset = await requestEmailAuth(f.base,'reset',{challenge_id:challenge.challenge_id,code,password:'replacement-password'});
  assert.equal(reset.success,true); assert.equal(reset.token,undefined);
  const call = token => fetch(f.base+'/mobile/data/users',{headers:{Authorization:'Bearer '+token}});
  for (const token of [before.token,google.token,jwt.sign({id:1,role:'student'},secret)]) assert.equal((await call(token)).status,401);
  assert.equal((await fetch(f.base+'/auth/me',{headers:{Authorization:'Bearer '+before.token}})).status,403);
  assert.ok((await requestGoogleAuth(f.base,'login',{email:identity.email,password:fields.password})).error);
  const after = await requestGoogleAuth(f.base,'login',{email:identity.email,password:'replacement-password'});
  assert.equal((await call(after.token)).status,200);
  const googleAfter = await requestGoogleAuth(f.base,'google',{google_id_token:'google-proof'});
  assert.equal((await call(googleAfter.token)).status,200);
  const feedback = createRecoveryFeedbackService({jwtSecret:secret,repository:{user:async id=>(await f.client.from('users').select('*').eq('id',id).maybeSingle()).data}});
  await assert.rejects(feedback.authorize(google.token,'student'),e=>e.status===401);
  assert.equal((await feedback.authorize(googleAfter.token,'student')).id,after.user.id);
  assert.equal((await requestEmailAuth(f.base,'reset',{challenge_id:challenge.challenge_id,code,password:'another-password'})).success,undefined);
});

test('duplicate registration races do not overwrite users and audit failures roll back verification atomically', async t => {
  const f = await fixture(t), challenge = await f.google.completeSignup(fields), code = f.emails[0].code;
  await f.db.exec("ALTER TABLE activity_logs ADD CONSTRAINT reject_registration_test CHECK(action <> 'register')");
  const body = {challenge_id:challenge.challenge_id,code};
  const failed = await f.post('email/verify',body); assert.equal(failed.status,503);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM users')).rows[0].n,0);
  assert.equal((await f.db.query('SELECT consumed_at FROM auth_email_codes')).rows[0].consumed_at,null);
  await f.db.exec('ALTER TABLE activity_logs DROP CONSTRAINT reject_registration_test');
  await f.db.query('INSERT INTO users(name,email,password,role,status) VALUES($1,$2,$3,$4,$5)',['Existing',identity.email,'untouched','student','active']);
  const conflict = await f.post('email/verify',body); assert.equal(conflict.status,409);
  const accounts = (await f.db.query('SELECT * FROM users')).rows;
  assert.equal(accounts.length,1); assert.equal(accounts[0].password,'untouched');
  assert.ok((await f.db.query('SELECT consumed_at FROM auth_email_codes')).rows[0].consumed_at);
});

test('unknown, suspended and admin reset requests return a generic challenge without sending mail', async t => {
  const f = await fixture(t);
  await f.db.exec("INSERT INTO users(name,email,password,role,status) VALUES('Admin','admin@dnsc.edu.ph','fixture','admin','active'),('Suspended','suspended@dnsc.edu.ph','fixture','student','suspended')");
  for (const email of ['missing@dnsc.edu.ph','admin@dnsc.edu.ph','suspended@dnsc.edu.ph']) {
    const result = await requestEmailAuth(f.base,'forgot',{email}); assert.equal(result.verificationRequired,true); assert.match(result.message,/If an active/);
  }
  assert.equal(f.emails.length,0);
});

test('SMTP/storage failures fail closed and pending secrets are inaccessible to database clients', async t => {
  const f = await fixture(t); f.mail.fail=true;
  const failed = await f.post('google/signup',fields); assert.equal(failed.status,503); assert.doesNotMatch(JSON.stringify(await failed.json()),/private SMTP/);
  const row = (await f.db.query('SELECT * FROM auth_email_codes')).rows[0]; assert.ok(row.consumed_at); assert.equal(row.delivered,false);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM users')).rows[0].n,0);
  await f.db.exec(migration);
  for (const role of ['anon','authenticated']) {
    await f.db.exec('SET ROLE '+role);
    try { await assert.rejects(f.db.query('SELECT * FROM auth_email_codes'),/permission denied/); await assert.rejects(f.db.query("SELECT consume_auth_email_code(NULL,'registration','x',NULL)"),/permission denied/); }
    finally { await f.db.exec('RESET ROLE'); }
  }
  await f.db.exec('DROP TABLE auth_email_codes');
  const unavailable = await f.post('password/forgot',{email:identity.email}); assert.equal(unavailable.status,503);
});

test('branded Gmail emails include an inline logo, plain text and a purpose-specific code', async () => {
  const sent = [];
  const sender = createAuthEmailSender({user:'sender@gmail.com',appPassword:'abcd efgh ijkl mnop',transport:{sendMail:async value=>{sent.push(value);return {accepted:['student@dnsc.edu.ph']};}}});
  for (const purpose of ['registration','password_reset']) await sender({email:identity.email,purpose,code:'012345'});
  assert.match(sent[0].html,/cid:lost-found-logo/); assert.match(sent[1].text,/school Google password stays the same/);
  assert.equal(sent[0].attachments[0].cid,'lost-found-logo'); assert.ok(sent[0].attachments[0].content.length>0);
  assert.match(authEmailTemplate({purpose:'registration',code:'<script>'}).html,/&lt;script&gt;/);
  assert.throws(()=>createAuthEmailSender({user:'',appPassword:''}),e=>e.status===503);
});
