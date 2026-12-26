import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('manifest advertises a square, scalable Fraktum Library icon',()=>{
  const manifest=JSON.parse(fs.readFileSync('public/manifest.webmanifest','utf8'));
  assert.ok(manifest.icons.length);
  for(const icon of manifest.icons){
    assert.equal(icon.type,'image/svg+xml');
    assert.equal(icon.sizes,'any');
    const svg=fs.readFileSync(`public${icon.src}`,'utf8');
    assert.match(svg,/<svg\b/);
    const viewBox=svg.match(/viewBox="([^"]+)"/)?.[1].split(/\s+/).map(Number);
    assert.ok(viewBox?.[2]>0);
    assert.equal(viewBox[2],viewBox[3]);
  }
});

test('favicon uses the same SVG icon as the installation manifest',()=>{
  const html=fs.readFileSync('index.html','utf8');
  const manifest=JSON.parse(fs.readFileSync('public/manifest.webmanifest','utf8'));
  const icon=html.match(/<link rel="icon" href="([^"]+)" type="([^"]+)"/);
  assert.ok(icon);
  assert.ok(manifest.icons.some(item=>item.src===icon[1]&&item.type===icon[2]));
});
