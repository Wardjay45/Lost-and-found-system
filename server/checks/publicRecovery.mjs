import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

// Mount the real application. A fixture that mounts its own email router cannot
// catch a release that drops the router or mounts it behind production access.
test('signed-out mobile recovery reaches input validation while private data stays protected', async t => {
  Object.assign(process.env, {
    SUPABASE_URL: 'https://isolated.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'isolated-test-only',
    JWT_SECRET: 'isolated-session-test-only',
    GMAIL_USER: 'sender@example.invalid',
    GMAIL_APP_PASSWORD: 'isolated-no-delivery',
  });
  const { default: app } = await import('../app.js');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const api = 'http://127.0.0.1:' + server.address().port + '/api';
  for (const endpoint of ['password/forgot', 'password/reset', 'email/resend', 'email/verify']) {
    const result = await fetch(api + '/auth/' + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(result.status, 400, endpoint);
    assert.match(result.headers.get('cache-control') || '', /no-store/);
    assert.match((await result.json()).error, endpoint === 'password/forgot' ? /valid email/i : /code/i);
  }
  assert.equal((await fetch(api + '/mobile/data/users')).status, 401);
  assert.equal((await fetch(api + '/found-items')).status, 401);
});
