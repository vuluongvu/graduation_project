import { captureFrame } from '../src/frame.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Api, validFile, waiting } from '../src/api.ts';
test('snapshot keeps the frame aspect ratio and encodes JPEG', async (t) => {
  const canvas = {
    getContext: () => ({drawImage() {}}),
    toBlob: (done, type) => done(new Blob(['frame'], { type })),
  };
  globalThis.document = { createElement: () => canvas };
  t.after(() => { delete globalThis.document; });
  assert.throws(() => captureFrame({readyState: 0}));
  const image = await captureFrame({videoWidth:1920,videoHeight:1080,readyState:2}, 960);
  assert.equal(image.type, 'image/jpeg');
  assert.equal(canvas.height, 540);
  assert.equal(canvas.width, 960);
});
test('camera sends only the frame, uses JWT and supports cancellation', async (t) => {
  const api = new Api();
  api.token = 'camera-test';
  const signal = new AbortController().signal;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/camera/frame');
    assert.equal(init.signal, signal);
    assert.equal(init.headers.get('Authorization'), 'Bearer camera-test');
    assert.equal(init.body.get('file').type, 'image/jpeg');
    return new Response('result', {headers:{'Content-Type':'image/jpeg'}});
  });
  const result = await api.camera(new Blob(['image'], {type:'image/jpeg'}), signal);
  assert.equal(result.type, 'image/jpeg');
});
test('check type, extension and size', () => {
  for (const [name, type, ok] of [
    ['a.JPG', 'image/jpeg', true],
    ['a.png', 'image/png', true],
    ['a.mp4', 'video/mp4', true],
    ['a.mp4', 'image/png', false],
    ['a.gif', 'image/gif', false],
  ]) {
    assert.equal(validFile(new File(['x'], name, { type })), ok);
  }
  assert.equal(validFile(new File([], 'a.png', { type: 'image/png' })), false);
});
test('upload uses authenticated multipart field file', async (t) => {
  const api = new Api();
  api.token = 'token';
  const file = new File(['abc'], 'a.jpg', { type: 'image/jpeg' });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/detections');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.get('Authorization'), 'Bearer token');
    assert.equal(init.headers.has('Content-Type'), false);
    assert.equal(init.body.get('file').name, 'a.jpg');
    return Response.json({ data: { id: 3, status: 'PENDING' } });
  });
  assert.equal((await api.upload(file)).id, 3);
});
test('an active detection displays a job conflict rather than an account error', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {status:409}));
  await assert.rejects(new Api().remove(4, new AbortController().signal), /Tác vụ chưa hoàn tất/);
});
test('only pending and processing jobs need polling', () => {
  assert.deepEqual(
    ['PENDING', 'PROCESSING', 'FAILED', 'COMPLETED'].map(waiting),
    [true, true, false, false],
  );
});
test('status request can be cancelled on exit', async (t) => {
  const signal = new AbortController().signal;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/detections/3');
    assert.equal(init.signal, signal);
    return Response.json({ data: { id: 3, status: 'FAILED' } });
  });
  assert.equal((await new Api().detail(3, signal)).status, 'FAILED');
});
test('comparison fetches the private original with the current JWT', async (t) => {
  const api = new Api();
  api.token = 'test';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/detections/9/original');
    assert.equal(init.headers.get('Authorization'), 'Bearer test');
    return new Response('png', {headers:{'Content-Type':'image/png'}});
  });
  const blob = await api.download({id:9,mediaType:'IMAGE'}, new AbortController().signal, 'original');
  assert.equal(blob.type, 'image/png');
});
test('download uses bearer and rejects non-media results', async (t) => {
  const api = new Api();
  api.token = 'test';
  let type = 'image/jpeg';
  const item = { id: 5, mediaType: 'IMAGE' };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/detections/5/download');
    assert.equal(init.headers.get('Authorization'), 'Bearer test');
    return new Response('media', { headers: { 'Content-Type': type } });
  });
  const signal = new AbortController().signal;
  assert.equal((await api.download(item, signal)).type, type);
  type = 'text/html';
  await assert.rejects(api.download(item, signal), { status: 502 });
  type = 'video/mp4';
  assert.equal(
    (await api.download({ ...item, mediaType: 'VIDEO' }, signal)).type,
    type,
  );
});
test('history uses current account and pagination, deletion accepts 204', async (t) => {
  const api = new Api();
  api.token = 'session';
  const signal = new AbortController().signal;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.get('Authorization'), 'Bearer session');
    if (init.method === 'DELETE') {
      assert.equal(url, '/api/v1/detections/11');
      return new Response(null, { status: 204 });
    }
    assert.equal(url, '/api/v1/detections?page=2&limit=10');
    return Response.json({ data: { items: [{ id: 11 }], total: 11 } });
  });
  const page = await api.history(2, signal);
  assert.equal(page.total, 11);
  assert.equal((await api.remove(page.items[0].id, signal)).status, 204);
});
test('a late 401 from a previous session cannot log out the next account', async (t) => {
  const api = new Api();
  api.token = 'old';
  t.mock.method(globalThis, 'fetch', async () => {
    api.token = 'new';
    return new Response(null, { status: 401 });
  });
  await assert.rejects(api.history(1, new AbortController().signal));
  assert.equal(api.token, 'new');
});
