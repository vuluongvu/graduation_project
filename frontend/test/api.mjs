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

test('a second 401 ends the session without a refresh loop', async (t) => {
  const api = new Api();
  api.token = 'expired';
  const fetch = t.mock.method(globalThis, 'fetch', async (url) =>
    url.endsWith('/refresh')
      ? Response.json({ data: { accessToken: 'new', userId: 1 } })
      : new Response(null, { status: 401 }),
  );
  await assert.rejects(api.request('auth/me'), { status: 401 });
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(api.token, '');
});

test('reload restores the session from the cookie and logout clears it', async (t) => {
  const api = new Api();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/me')) {
      assert.equal(init.headers.get('Authorization'), 'Bearer restored');
      return Response.json({ data: { username: 'student' } });
    }
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.get('X-Requested-With'), 'XMLHttpRequest');
    assert.equal(init.headers.has('Authorization'), false);
    if (url.endsWith('/logout')) return new Response(null, { status: 204 });
    assert.equal(url, '/api/v1/auth/refresh');
    return Response.json({ data: { accessToken: 'restored', userId: 1 } });
  });
  assert.equal(await api.restore(), 'student');
  await api.logout();
  assert.equal(api.token, '');
});

test('concurrent 401s share one refresh and retry once', async (t) => {
  const api = new Api();
  api.token = 'expired';
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/refresh')) {
      count++;
      return Response.json({ data: { accessToken: 'fresh', userId: 1 } });
    }
    if (init.headers.get('Authorization') === 'Bearer expired') {
      return new Response(null, { status: 401 });
    }
    assert.equal(init.headers.get('Authorization'), 'Bearer fresh');
    return Response.json({ data: 'ok' });
  });
  assert.deepEqual(
    await Promise.all([api.request('auth/me'), api.request('auth/me')]),
    ['ok', 'ok'],
  );
  assert.equal(count, 1);
});

test('never retries a deletion under another account after a cookie change', async (t) => {
  const api = new Api();
  let owner = 1;
  let deletes = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/refresh'))
      return Response.json({
        data: { accessToken: 'token' + owner, userId: owner },
      });
    if (url.endsWith('/me'))
      return Response.json({ data: { username: 'student' } });
    deletes++;
    return new Response(null, { status: 401 });
  });
  await api.restore();
  owner = 2;
  await assert.rejects(api.remove(1, new AbortController().signal), {
    status: 401,
  });
  assert.equal(deletes, 1);
  assert.equal(api.token, '');
});
