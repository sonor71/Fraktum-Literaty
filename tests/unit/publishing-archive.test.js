import test from 'node:test';
import assert from 'node:assert/strict';
import {archivePath,readArchive,writeArchive} from '../../src/publishing/Archive.js';

const utf8=value=>new globalThis.TextEncoder().encode(value);

test('ZIP archive round-trip checks sizes, compression and local paths',()=>{
  const packageBytes=writeArchive({mimetype:[utf8('application/epub+zip'),{level:0}],'EPUB/story.xhtml':utf8('Кириллица '.repeat(100))});
  const archive=readArchive(packageBytes);
  assert.deepEqual(archive.names,['mimetype','EPUB/story.xhtml']);
  assert.equal(new globalThis.TextDecoder().decode(archive.get('EPUB/story.xhtml')),'Кириллица '.repeat(100));
  assert.throws(()=>readArchive(packageBytes.subarray(0,-2)),/ZIP/);
  assert.throws(()=>readArchive(packageBytes,{file:1000,entry:20,expanded:100}),/объём распаковки/);
  assert.throws(()=>readArchive(writeArchive({'../outside':utf8('file')})),/ZIP/);
  assert.equal(archivePath('EPUB/Text/c1.xhtml','../Images/cover%20one.png'),'EPUB/Images/cover one.png');
  assert.equal(archivePath('EPUB/c1.xhtml','../../file'),null);
  assert.equal(archivePath('EPUB/c1.xhtml','%2e%2e/%2e%2e/x'),null);
  assert.equal(archivePath('EPUB/c1.xhtml','https://foreign.example/image'),null);
});

test('forged central length and damaged CRC fail before bytes are used',()=>{
  const original=writeArchive({'payload.txt':utf8('Очень большой текст '.repeat(500))});
  const high=original.slice();
  const view=new DataView(high.buffer);
  const central=view.getUint32(high.length-6,true);
  view.setUint32(central+24,100,true);
  assert.throws(()=>readArchive(high).get('payload.txt'),/ZIP/);
  const corrupted=original.slice();
  const checksum=new DataView(corrupted.buffer);
  checksum.setUint32(central+16,0,true);
  assert.throws(()=>readArchive(corrupted).get('payload.txt'),/ZIP/);
});
