import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeImageVariants, imageProcessor } from '../server/src/images.js';

test('real JPEG variants have bounded dimensions and bytes after orientation correction', async () => {
  const sharp = await imageProcessor();
  const input = await sharp({ create: { width: 320, height: 640, channels: 3, background: '#937755' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  assert.ok(input.length < 50000);
  const variants = await encodeImageVariants(input, sharp);
  for (const [kind, dimensions] of [['detail', [640, 320]], ['list', [320, 160]], ['avatar', [96, 48]]]) {
    assert.ok(variants[kind].length <= ({detail:49999,list:30*1024,avatar:6*1024}[kind]));
    const meta = await sharp(variants[kind]).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.deepEqual([meta.width, meta.height], dimensions);
    assert.equal(meta.orientation, undefined);
  }
});

test('small legacy images are never enlarged', async () => {
  const sharp = await imageProcessor();
  const input = await sharp({ create: { width: 48, height: 24, channels: 4, background: '#779999' } }).png().toBuffer();
  const variants = await encodeImageVariants(input, sharp);
  for (const output of Object.values(variants)) {
    const meta = await sharp(output).metadata();
    assert.deepEqual([meta.width, meta.height], [48, 24]);
    assert.ok(output.length < 50000);
  }
});

test('invalid data, oversized inputs, unsupported GIF and huge dimensions are rejected before persistence', async () => {
  const sharp = await imageProcessor();
  await assert.rejects(encodeImageVariants(Buffer.from('not an image'), sharp), /无效/);
  await assert.rejects(encodeImageVariants(Buffer.alloc(50000), sharp), /50 KB/);
  const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#779999' } }).gif().toBuffer();
  await assert.rejects(encodeImageVariants(gif, sharp), /静态/);
  const huge = await sharp({ create: { width: 641, height: 320, channels: 3, background: '#779999' } }).jpeg({ quality: 10 }).toBuffer();
  assert.ok(huge.length < 50000);
  await assert.rejects(encodeImageVariants(huge, sharp), /640/);
});

test('representative textured input respects each real encoder byte budget',async()=>{
 const sharp=await imageProcessor();const raw=Buffer.alloc(640*640*3);let seed=42;for(let i=0;i<raw.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;raw[i]=seed>>>24;}
 const input=await sharp(raw,{raw:{width:640,height:640,channels:3}}).jpeg({quality:10}).toBuffer();assert.ok(input.length<50000);const output=await encodeImageVariants(input,sharp);
 const report={input:input.length};for(const kind of ['detail','list','avatar']){assert.ok(output[kind].length<={detail:49999,list:30*1024,avatar:6*1024}[kind]);report[kind]=output[kind].length;}
 const previous={};for(const [kind,size] of [['detail',1200],['list',400],['avatar',128]]){let bytes;for(const quality of [70,50,30,15]){bytes=await sharp(input,{limitInputPixels:16000000,animated:false,failOn:'warning'}).rotate().resize({width:size,height:size,fit:'inside',withoutEnlargement:true}).jpeg({quality,mozjpeg:true}).toBuffer();if(bytes.length<=204800)break;}previous[kind]=bytes.length;}report.previousEncoder=previous;console.log('Real image byte sample '+JSON.stringify(report));
});
