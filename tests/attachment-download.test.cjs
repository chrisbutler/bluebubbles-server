const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const ts = require('../packages/server/node_modules/typescript');

function router(record, options = {}) {
  let downloads = 0;
  const exists = value => value === '/downloaded/photo.heic';
  const hydrated = { guid: 'photo', filePath: '/downloaded/photo.heic', getMimeType: () => 'image/heic' };
  class ApiError extends Error { constructor({ error }) { super(error); } }
  const deps = {
    electron: {}, fs: { default: { existsSync: exists } },
    '@server': { Server: () => ({ iMessageRepo: { getAttachment: async () => record }, repo: { getConfig: () => options.privateApi !== false }, log() {} }) },
    '@server/fileSystem': { FileSystem: { getRealPath: value => value } },
    '@server/databases/imessage/helpers/utils': {},
    '@server/helpers/utils': { isTruthyBool: value => value === 'true' },
    '@server/api/interfaces/attachmentInterface': { AttachmentInterface: { forceDownload: async () => { downloads++; return hydrated; } } },
    '../responses/success': { FileStream: class { constructor(ctx, filePath, mimeType) { this.result = { filePath, mimeType }; } send() { return this.result; } } },
    '../responses/errors': { BadRequest: ApiError, NotFound: ApiError, ServerError: ApiError },
    '@server/api/serializers/AttachmentSerializer': {}
  };
  const filename = path.resolve(__dirname, '../packages/server/src/server/api/http/api/v1/routers/attachmentRouter.ts');
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${js}\n})`, { filename })(name => {
    if (!Object.hasOwn(deps, name)) throw new Error(`Unexpected dependency ${name}`);
    return deps[name];
  }, mod, mod.exports);
  return { call: force => mod.exports.AttachmentRouter.download({ params: { guid: 'photo' }, request: { query: { original: 'true', ...(force === undefined ? {} : { force }) } } }), downloads: () => downloads };
}

test('synced attachment records with absent files download through Messages before streaming', async () => {
  for (const filePath of [null, '/missing/photo.heic']) {
    const r = router({ guid: 'photo', filePath, getMimeType: () => 'image/heic' });
    assert.deepEqual(await r.call(), { filePath: '/downloaded/photo.heic', mimeType: 'image/heic' });
    assert.equal(r.downloads(), 1);
  }
});
test('existing files stream without downloading again', async () => {
  const r = router({ guid: 'photo', filePath: '/downloaded/photo.heic', getMimeType: () => 'image/heic' });
  assert.equal((await r.call()).filePath, '/downloaded/photo.heic');
  assert.equal(r.downloads(), 0);
});
test('missing attachment records never invoke the helper with null', async () => {
  const r = router(null);
  await assert.rejects(r.call(), /Attachment does not exist/);
  assert.equal(r.downloads(), 0);
});
test('force=false and disabled private API preserve download opt-outs', async () => {
  for (const options of [{ privateApi: false }, {}]) {
    const r = router({ guid: 'photo', filePath: null, getMimeType: () => 'image/heic' }, options);
    await assert.rejects(r.call(options.privateApi === false ? undefined : 'false'), /Attachment does not exist in disk/);
    assert.equal(r.downloads(), 0);
  }
});

test('attachment responses stream Unicode filenames with a valid Content-Disposition header', async t => {
  const Koa = require('koa');
  const { parse } = require('content-disposition');
  const filename = path.resolve(__dirname, '../packages/server/src/server/api/http/api/v1/responses/success.ts');
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${js}\n})`, { filename })(
    name => name === './types' ? {} : require(name), mod, mod.exports
  );
  const name = 'Screenshot "today" at 10.22.11\u202fAM.png';
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'bb-filename-'));
  const file = path.join(directory, name);
  const bytes = Buffer.from('image payload');
  fs.writeFileSync(file, bytes);
  t.after(() => fs.rmSync(directory, { recursive: true }));
  const app = new Koa();
  app.use(ctx => new mod.exports.FileStream(ctx, file, 'image/png').send());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');

  const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(parse(response.headers.get('content-disposition')).parameters.filename, name);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
});
