const MAX_IMAGE_BYTES = 49999;

function getLocalFileSize(filePath) {
  return new Promise((resolve, reject) => {
    if (typeof wx.getFileInfo !== 'function') {
      reject(new Error('无法检查压缩图片大小，请更新微信版本后重试'));
      return;
    }
    wx.getFileInfo({
      filePath,
      success(result) {
        if (!result || !Number.isSafeInteger(result.size) || result.size < 0) {
          reject(new Error('无法读取压缩图片大小，请重新选择图片'));
          return;
        }
        resolve(result.size);
      },
      fail(error) { reject(new Error((error && error.errMsg) || '无法检查压缩图片大小，请重新选择图片')); },
    });
  });
}

async function assertImageSize(filePath, maxBytes = MAX_IMAGE_BYTES) {
  const size = await getLocalFileSize(filePath);
  if (size > maxBytes) {
    const error = new Error(`压缩后图片仍超过 ${Math.ceil(maxBytes / 1000)} KB`);
    error.code = 'IMAGE_TOO_LARGE';
    throw error;
  }
  return size;
}

function compressAtQuality(src, quality, dimensions = {}) {
  return new Promise((resolve, reject) => {
    try {
      wx.compressImage({
        src,
        quality,
        ...dimensions,
        success(result) {
          if (!result || !result.tempFilePath) {
            reject(new Error('压缩后未获取到图片'));
            return;
          }
          resolve(result.tempFilePath);
        },
        fail(error) { reject(new Error((error && error.errMsg) || '图片压缩失败')); },
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function compressLocalImage(src, quality = 55, maxBytes = MAX_IMAGE_BYTES) {
  if (!src || typeof src !== 'string') throw new Error('图片路径无效');
  if (typeof wx.compressImage !== 'function') throw new Error('当前微信版本不支持图片压缩');
  const info=await new Promise((resolve,reject)=>wx.getImageInfo({src,success:resolve,fail:reject}));
  const scale=Math.min(1,640/info.width,640/info.height);
  const dimensions={compressedWidth:Math.max(1,Math.round(info.width*scale)),compressedHeight:Math.max(1,Math.round(info.height*scale))};
  const qualities = [quality, 40, 25, 15, 5].filter((value, index, values) => value <= quality && values.indexOf(value) === index);
  let oversized = false;
  for (const currentQuality of qualities) {
    const compressedPath = await compressAtQuality(src, currentQuality, dimensions);
    try {
      await assertImageSize(compressedPath, maxBytes);
      return compressedPath;
    } catch (error) {
      if (error.code !== 'IMAGE_TOO_LARGE') throw error;
      oversized = true;
    }
  }
  if (oversized) throw new Error(`图片压缩后仍超过 ${Math.floor(maxBytes / 1024)} KB，请换一张像素更小的图片`);
  throw new Error('图片压缩失败，请重新选择');
}

module.exports = { MAX_IMAGE_BYTES, assertImageSize, compressLocalImage, getLocalFileSize };
