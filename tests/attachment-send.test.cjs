const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../packages/server/node_modules/typescript');

const filename = path.resolve(__dirname, '../packages/server/src/server/api/privateApi/apis/PrivateApiAttachment.ts');
const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
class FakeAction {
  constructor() { this.sent = []; }
  throwForNoMissingFields() {}
  async sendApiMessage(action, data) { this.sent.push({ action, data }); return { identifier: 'sent' }; }
}
const deps = {
  '@server': {},
  '.': { PrivateApiAction: FakeAction },
  '@server/managers/transactionManager/transactionPromise': {
    TransactionPromise: class {}, TransactionType: { ATTACHMENT: 'attachment' }
  }
};
const mod = { exports: {} };
vm.runInThisContext(`(function(require,module,exports){${js}\n})`, { filename })(name => {
  if (!Object.hasOwn(deps, name)) throw new Error(`Unexpected dependency ${name}`);
  return deps[name];
}, mod, mod.exports);
const { PrivateApiAttachment } = mod.exports;

test('ordinary attachments never pass an empty reply target or a string index to Messages', async () => {
  for (const selectedMessageGuid of ['', null, undefined]) {
    const api = new PrivateApiAttachment();
    await api.send({ chatGuid: 'chat', filePath: '/test/image.png', selectedMessageGuid, partIndex: '0' });
    assert.equal(api.sent[0].action, 'send-attachment');
    assert.equal(api.sent[0].data.selectedMessageGuid, null);
    assert.equal(api.sent[0].data.partIndex, 0);
  }
});

test('attachment replies use a numeric part index for multipart and JSON callers', async () => {
  for (const partIndex of [0, '0', 2, '2']) {
    const api = new PrivateApiAttachment();
    await api.send({ chatGuid: 'chat', filePath: '/test/image.png', selectedMessageGuid: 'original', partIndex });
    assert.equal(api.sent[0].data.selectedMessageGuid, 'original');
    assert.equal(api.sent[0].data.partIndex, Number(partIndex));
  }
});

test('invalid attachment reply indices cannot reach Messages', async () => {
  for (const partIndex of ['invalid', -1, 0.5]) {
    const api = new PrivateApiAttachment();
    await assert.rejects(api.send({ chatGuid: 'chat', filePath: '/test/image.png', selectedMessageGuid: 'original', partIndex }), /part index/);
    assert.equal(api.sent.length, 0);
  }
});
