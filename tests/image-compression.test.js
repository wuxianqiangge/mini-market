const test = require('node:test');
const assert = require('node:assert/strict');
const { compressLocalImage } = require('../utils/imageCompression');

test('compresses a selected image before it is saved for listing', async () => {
  let parameters;
  global.wx = {
    getImageInfo(options){options.success({width:640,height:480});},
    compressImage(options) {
      parameters = options;
      options.success({ tempFilePath: '/tmp/compressed.jpg' });
    },
    getFileInfo(options) { options.success({ size: 49000 }); },
  };
  assert.equal(await compressLocalImage('/tmp/original.jpg'), '/tmp/compressed.jpg');
  assert.equal(parameters.src, '/tmp/original.jpg');
  assert.equal(parameters.quality, 55);
  assert.equal(parameters.compressedWidth,640);assert.equal(parameters.compressedHeight,480);
});

test('reports compression errors instead of using the original large file', async () => {
  global.wx = {
    getImageInfo(options){options.success({width:640,height:480});},
    compressImage(options) { options.fail({ errMsg: 'compress failed' }); },
    getFileInfo(options) { options.success({ size: 180000 }); },
  };
  await assert.rejects(compressLocalImage('/tmp/original.jpg'), /compress failed/);
});

test('keeps lowering quality until the compressed image is strictly below 50 KB', async () => {
  const qualities = [];
  global.wx = {
    getImageInfo(options){options.success({width:1280,height:960});},
    compressImage(options) {
      qualities.push(options.quality);
      options.success({ tempFilePath: `/tmp/quality-${options.quality}.jpg` });
    },
    getFileInfo(options) { options.success({ size: options.filePath.includes('quality-25') ? 49999 : 50000 }); },
  };
  assert.equal(await compressLocalImage('/tmp/original.jpg'), '/tmp/quality-25.jpg');
  assert.deepEqual(qualities, [55, 40, 25]);
});

test('fails closed if the compressed file size cannot be checked', async () => {
  global.wx = {getImageInfo(options){options.success({width:320,height:240});}, compressImage(options) { options.success({ tempFilePath: '/tmp/image.jpg' }); } };
  await assert.rejects(compressLocalImage('/tmp/original.jpg'), /无法检查压缩图片大小/);
});

test('rejects images that remain at or above 50 KB at the lowest compression quality', async () => {
  const qualities = [];
  global.wx = {
    getImageInfo(options){options.success({width:640,height:480});},
    compressImage(options) { qualities.push(options.quality); options.success({ tempFilePath: '/tmp/still-large.jpg' }); },
    getFileInfo(options) { options.success({ size: 50000 }); },
  };
  await assert.rejects(compressLocalImage('/tmp/original.jpg'), /仍超过/);
  assert.deepEqual(qualities, [55, 40, 25, 15, 5]);
});
test('small images are not enlarged and large images retain aspect ratio within 640 pixels',async()=>{
 for(const [width,height,outWidth,outHeight]of [[200,100,200,100],[1280,960,640,480]]){
  let parameters;global.wx={getImageInfo:o=>o.success({width,height}),compressImage:o=>{parameters=o;o.success({tempFilePath:'/small.jpg'});},getFileInfo:o=>o.success({size:49999})};
  await compressLocalImage('/original.jpg');assert.equal(parameters.compressedWidth,outWidth);assert.equal(parameters.compressedHeight,outHeight);
 }
});
