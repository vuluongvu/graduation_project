import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Detection,
  DetectionStatus,
} from '../src/detections/entities/detection.entity.js';
import { DetectionsWorker } from '../src/detections/detections.worker.js';
import { FileStorageService } from '../src/detections/file-storage.service.js';
import { JwtService } from '@nestjs/jwt';

// Use a separate migrated test database. Never fall back to the application's .env.
describe('POST /api/v1/detections', () => {
  const url = '/api/v1/detections';
  let app: INestApplication;
  let root: string;
  let db: DataSource;
  let token: string;
  let other: string;
  let jpg: Buffer, png: Buffer, mp4: Buffer;
  const ids: number[] = [];

  beforeAll(async () => {
    if (
      !process.env.DB_NAME?.endsWith('_test') ||
      !process.env.DB_HOST ||
      !process.env.DB_USERNAME ||
      !process.env.DB_PORT ||
      process.env.DB_PASSWORD === undefined
    ) {
      throw new Error(
        'Set DB_* explicitly to a migrated MySQL database ending in _test',
      );
    }
    root = await mkdtemp(join(tmpdir(), 'detection-'));
    vi.stubEnv('STORAGE_ROOT', root);
    vi.stubEnv('IMAGE_MAX_MB', '1');
    vi.stubEnv('VIDEO_MAX_MB', '2');
    vi.stubEnv('JWT_SECRET', randomUUID());
    vi.stubEnv('JWT_REFRESH_SECRET', randomUUID());
    vi.stubEnv('CORS_ORIGIN', 'https://app.example.org');
    vi.stubEnv('JWT_EXPIRATION', '5m');
    vi.spyOn(ThrottlerGuard.prototype, 'canActivate').mockResolvedValue(true);
    const { AppModule } = await import('../src/app.module.js');
    const module = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DetectionsWorker)
      .useValue({})
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    db = app.get(DataSource);
    async function register() {
      const username = randomUUID();
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          username,
          email: username + '@example.org',
          password: randomUUID(),
        })
        .expect(201);
      const jwt = res.body.data.accessToken;
      ids.push(app.get(JwtService).verify(jwt).sub);
      return jwt;
    }
    token = await register();
    other = await register();
    function sample(format: string) {
      return execFileSync(
        'ffmpeg',
        [
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=blue:s=32x32:d=0.2',
          ...(format === 'mp4'
            ? ['-c:v', 'mpeg4', '-movflags', 'frag_keyframe+empty_moov']
            : ['-frames:v', '1', '-c:v', format === 'mjpeg' ? 'mjpeg' : 'png']),
          '-f',
          format,
          'pipe:1',
        ],
        { windowsHide: true },
      );
    }
    jpg = sample('mjpeg');
    png = sample('image2pipe');
    mp4 = sample('mp4');
  }, 60000);

  afterAll(async () => {
    if (db && ids.length) {
      await db
        .getRepository(Detection)
        .delete(ids.map((userId) => ({ userId })));
      await db.getRepository('User').delete(ids);
    }
    await app?.close();
    if (root) await rm(root, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('only exposes the authenticated profile and disables legacy users routes', async () => {
    const client = request(app.getHttpServer());
    const auth = 'Bearer ' + token;
    const target = app.get(JwtService).verify(other).username;
    const profile = await client.get('/api/v1/auth/me').set('Authorization', auth).expect(200);
    expect(profile.body.data.userId).toBe(ids[0]);
    const path = '/api/v1/users/' + target;
    await client.get(path).set('Authorization', auth).expect(404);
    await client.put(path).set('Authorization', auth).send({ username: randomUUID() }).expect(404);
    await client.post('/api/v1/users').set('Authorization', auth).expect(404);
    expect(await db.getRepository('User').findOneBy({ id: ids[1] })).toMatchObject({ username: target });
  });

  it('rotates a single HttpOnly refresh cookie and revokes it on logout or password change', async () => {
    const client = request(app.getHttpServer());
    const auth = '/api/v1/auth/';
    const credentials = { username: randomUUID(), password: randomUUID() };
    const registered = await client.post(auth + 'register')
      .send({ ...credentials, email: credentials.username + '@example.org' })
      .expect(201);
    ids.push(registered.body.data.userId);
    expect(registered.body.data.refreshToken).toBeUndefined();
    const header = registered.headers['set-cookie'][0];
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/v1/auth', 'Max-Age=604800']) {
      expect(header.includes(flag)).toBe(true);
    }
    const first = header.split(';')[0];
    const send = (cookie: string, path = 'refresh') => client.post(auth + path)
      .set('X-Requested-With', 'XMLHttpRequest').set('Cookie', cookie);
    await client.post(auth + 'refresh').set('Cookie', first).expect(403);
    await send(first).set('Origin', 'https://other.example.org').expect(403);
    await send('refreshToken=' + registered.body.data.accessToken).expect(401);
    await client.get(auth + 'me').auth(first.split('=')[1], { type: 'bearer' }).expect(401);
    const expired = app.get(JwtService).sign({ sub: registered.body.data.userId }, {
      secret: process.env.JWT_REFRESH_SECRET, expiresIn: -1,
    });
    await send('refreshToken=' + expired).expect(401);
    const attempts = await Promise.all([send(first), send(first)]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 401]);
    const refreshed = attempts.find(r => r.status === 200)!;
    const second = refreshed.headers['set-cookie'][0].split(';')[0];
    await send(first).expect(401);
    await client.get(auth + 'me').auth(refreshed.body.data.accessToken, { type: 'bearer' }).expect(200);
    const logout = await send(second, 'logout').expect(204);
    expect(logout.headers['set-cookie'][0].includes('Expires=Thu, 01 Jan 1970')).toBe(true);
    await send(second).expect(401);
    const login = () => client.post(auth + 'login').send(credentials).expect(201);
    const old = await login();
    const current = await login();
    await send(old.headers['set-cookie'][0].split(';')[0]).expect(401);
    const newPassword = randomUUID();
    await client.patch(auth + 'change-password')
      .auth(current.body.data.accessToken, { type: 'bearer' })
      .send({ currentPassword: credentials.password, newPassword, confirmPassword: newPassword })
      .expect(200);
    await send(current.headers['set-cookie'][0].split(';')[0]).expect(401);
  }, 30000);

  const post = (jwt = token) =>
    request(app.getHttpServer()).post(url).auth(jwt, { type: 'bearer' });

  it('saves private media under unique keys for the JWT owner', async () => {
    for (const [data, name, jwt] of [
      [jpg, 'a.jpg', token],
      [jpg, 'a.jpg', other],
      [png, 'ảnh.png', token],
      [mp4, 'a.mp4', token],
    ] as const) {
      const res = await post(jwt).attach('file', data, name).expect(201);
      const { id } = res.body.data;
      expect(res.body.data).toEqual({
        id,
        originalName: name,
        fileSize: data.length,
        mediaType: data === mp4 ? 'VIDEO' : 'IMAGE',
        status: 'PENDING',
      });
      const row = await db.getRepository(Detection).findOneByOrFail({ id });
      expect(row.userId).toBe(jwt === token ? ids[0] : ids[1]);
      expect(row.inputKey).toMatch(/^input_[a-f0-9-]{36}\.(jpg|png|mp4)$/);
      expect(row.outputKey).toBeNull();
      expect(await readFile(join(root, row.inputKey))).toEqual(data);
    }
    expect(await readdir(root)).toHaveLength(4);
  }, 30000);

  it('paginates only the owner history without storage keys', async () => {
    await post().attach('file', jpg, 'first.jpg').expect(201);
    await post().attach('file', jpg, 'second.jpg').expect(201);
    await post(other).attach('file', jpg, 'private.jpg').expect(201);
    const history = (page: number) => request(app.getHttpServer()).get(url+'?limit=1&page='+page).auth(token, {type:'bearer'});
    await request(app.getHttpServer()).get(url).expect(401);
    await history(0).expect(400);
    const first = (await history(1).expect(200)).body.data;
    const second = (await history(2).expect(200)).body.data;
    expect(first.total).toBe(await db.getRepository(Detection).countBy({userId:ids[0]}));
    expect(first.items).toHaveLength(1);
    expect(first.items[0].originalName).toBe('second.jpg');
    expect(first.items[0]).not.toHaveProperty('inputKey');
    expect(first.items[0].id).toBeGreaterThan(second.items[0].id);
  });

  it('pairs PNG and JPEG keys, supports old inputs and retries', async () => {
    const storage = app.get(FileStorageService);
    const id = randomUUID();
    const inputKey = `input_${id}.png`;
    const outputKey = `output_${id}.jpg`;
    await writeFile(join(root, inputKey), png);
    expect((await storage.openInput(inputKey)).size).toBe(png.length);
    const result = await storage.saveResult(
      inputKey,
      new Response(new Uint8Array(jpg)).body!,
    );
    expect(result.outputKey).toBe(outputKey);
    expect(
      await storage.saveResult(
        inputKey,
        new Response(new Uint8Array(jpg)).body!,
      ),
    ).toEqual(result);
    expect(await readFile(result.path)).toEqual(jpg);
    const legacy = `${randomUUID()}.jpeg`;
    await writeFile(join(root, legacy), jpg);
    expect((await storage.openInput(legacy)).size).toBe(jpg.length);
    expect(
      (
        await storage.saveResult(
          legacy,
          new Response(new Uint8Array(jpg)).body!,
        )
      ).outputKey,
    ).toBe(`output_${legacy.slice(0, -5)}.jpg`);
    expect(() => storage.openInput('../' + legacy)).toThrow();
    expect(() => storage.openInput(outputKey)).toThrow();
  }, 30000);

  it.each(['video', 'image'])(
    'only the owner can read a %s result',
    async (kind) => {
      const video = kind === 'video';
      const bytes = video ? mp4 : jpg;
      const mime = video ? 'video/mp4' : 'image/jpeg';
      const res = await post()
        .attach('file', bytes, video ? 'a.mp4' : 'a.jpg')
        .expect(201);
      const id = res.body.data.id;
      const path = url + '/' + id;
      const get = (suffix: string, jwt: string) =>
        request(app.getHttpServer())
          .get(path + suffix)
          .auth(jwt, { type: 'bearer' });
      await request(app.getHttpServer()).get(path).expect(401);
      await get('', other).expect(404);
      await get('/original', other).expect(404);
      await get('/original', token).expect(200).expect('Content-Type', mime);
      await get('/download', token).expect(409);
      const detail = (await get('', token).expect(200)).body.data;
      expect(detail.status).toBe('PENDING');
      for (const key of ['userId', 'inputKey', 'outputKey'])
        expect(detail).not.toHaveProperty(key);
      const repo = db.getRepository(Detection);
      const row = await repo.findOneByOrFail({ id });
      const storage = app.get(FileStorageService);
      const output = await storage.saveResult(
        row.inputKey,
        new Response(new Uint8Array(bytes)).body!,
      );
      await repo.update(
        { id },
        { status: DetectionStatus.COMPLETED, outputKey: output.outputKey },
      );
      await get('/download', other).expect(404);
      const result = await get('/download', token)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200)
        .expect('Content-Type', mime);
      expect(result.body).toEqual(bytes);
      await storage.remove(output.path);
      await get('/download', token).expect(404);
    },
    30000,
  );

  it('deletes only finished jobs owned by the caller and cleans both files', async () => {
    const id = (await post().attach('file', jpg, 'delete.jpg').expect(201)).body.data.id;
    const del = (jwt: string) => request(app.getHttpServer()).delete(url + '/' + id).auth(jwt, {type: 'bearer'});
    const repo = db.getRepository(Detection);
    const row = await repo.findOneByOrFail({id});
    await del(token).expect(409);
    await repo.update({id}, {status: DetectionStatus.PROCESSING});
    await del(token).expect(409);
    const output = await app.get(FileStorageService).saveResult(row.inputKey, new Response(new Uint8Array(jpg)).body!);
    await repo.update({id}, {status: DetectionStatus.COMPLETED, outputKey: output.outputKey});
    await del(other).expect(404);
    expect(await readFile(output.path)).toEqual(jpg);
    await del(token).expect(204);
    await del(token).expect(404);
    expect(await readdir(root)).not.toContain(row.inputKey);
    expect(await readdir(root)).not.toContain(output.outputKey);
  },30000);

  it('removes partial video output on stream failure', async () => {
    const storage = app.get(FileStorageService);
    const before = await readdir(root);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(mp4));
      },
      pull(controller) {
        controller.error(new Error('broken stream'));
      },
    });
    await expect(
      storage.saveResult(`input_${randomUUID()}.mp4`, body),
    ).rejects.toThrow();
    expect(await readdir(root)).toEqual(before);
  });

  it('rejects invalid requests and cleans up on foreign key failure', async () => {
    const before = await readdir(root);
    await request(app.getHttpServer())
      .post(url)
      .attach('file', jpg, 'a.jpg')
      .expect(401);
    await post('invalid').attach('file', jpg, 'a.jpg').expect(401);
    await post().expect(400);
    await post().attach('file', Buffer.alloc(0), 'empty.jpg').expect(400);
    await post().attach('file', png, 'fake.jpg').expect(400);
    await post().attach('file', jpg.subarray(0, 12), 'broken.jpg').expect(400);
    await post()
      .attach('file', jpg, 'a.jpg')
      .attach('file', jpg, 'b.jpg')
      .expect(400);
    await post()
      .attach('file', jpg, 'a.jpg')
      .field('userId', String(ids[1]))
      .expect(400);
    await post()
      .attach('file', Buffer.alloc(1024 ** 2 + 1), 'big.png')
      .expect(413);
    await post()
      .attach('file', Buffer.alloc(2 * 1024 ** 2 + 1), 'big.mp4')
      .expect(413);
    // JWT hợp lệ nhưng user không tồn tại để MySQL từ chối khóa ngoại sau khi file đã đổi tên.
    const missing = app.get(JwtService).sign({ sub: 2147483647 });
    await post(missing).attach('file', jpg, 'fail.jpg').expect(500);
    expect(await readdir(root)).toEqual(before);
  }, 30000);
});
