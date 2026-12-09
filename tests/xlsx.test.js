'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { buildXlsx, crc32, colName } = require('../lib/xlsx.js');

test('crc32: 알려진 값', () => {
  assert.strictEqual(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('colName: A, Z, AA, AZ', () => {
  assert.deepStrictEqual([0, 25, 26, 51].map(colName), ['A', 'Z', 'AA', 'AZ']);
});

test('buildXlsx: zip 구조와 셀 내용', () => {
  const bytes = buildXlsx([
    { name: '저장한 용어', columns: [{ header: '용어' }, { header: '뜻' }], rows: [['PER', 'a < b & "c"']] },
    { name: '빈 시트', columns: [{ header: '용어' }], rows: [] },
  ]);
  const view = new DataView(bytes.buffer);
  assert.strictEqual(view.getUint32(0, true), 0x04034b50, '로컬 파일 헤더로 시작');
  assert.strictEqual(view.getUint32(bytes.length - 22, true), 0x06054b50, '끝 레코드로 끝남');
  assert.strictEqual(view.getUint16(bytes.length - 22 + 10, true), 7, '파일 7개');

  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('a &lt; b &amp; &quot;c&quot;'), '특수문자 이스케이프');
  assert.ok(text.includes('name="저장한 용어"'));
});
