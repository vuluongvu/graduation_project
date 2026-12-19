import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../src/api.ts';
for (const method of ['login', 'register', 'google']) {
  test(method + ' exchanges credentials for a bearer token', async (t) => {
    const api = new Api();
    const body =
      method === 'google'
        ? { code: 'test-code' }
        : { username: 'abcdefgh', password: 'abcdefgh' };
    const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url === '/api/v1/auth/' + method) {
        assert.deepEqual(JSON.parse(init.body), body);
        return Response.json({ data: { accessToken: 'test' } });
      }
      assert.equal(url, '/api/v1/auth/me');
      assert.equal(init.headers.get('Authorization'), 'Bearer test');
      return Response.json({ data: { username: 'abcdefgh' } });
    });
    assert.equal(await api.signIn(method, body), 'abcdefgh');
    assert.equal(fetch.mock.callCount(), 2);
  });
}
test('401 clears the token', async (t) => {
  const api = new Api();
  api.token = 'expired';
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 401 }),
  );
  await assert.rejects(api.request('auth/me'), { status: 401 });
  assert.equal(api.token, '');
});
