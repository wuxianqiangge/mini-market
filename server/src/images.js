import { randomUUID } from 'node:crypto';
import { mkdir, open, unlink, statfs } from 'node:fs/promises';
import path from 'node:path';

export const MAX_IMAGE_BYTES = 49999;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
let sharpPromise;
export async function imageProcessor() {
  sharpPromise ||= import('sharp').then(({ default: sharp }) => {
    sharp.concurrency(1);
    sharp.cache({ memory: 16, files: 0, items: 32 });
    return sharp;
  });
  return sharpPromise;
}

export async function encodeImageVariants(input, processor) {
  if (!input?.length || input.length > MAX_IMAGE_BYTES) fail('图片必须小于 50 KB', 413);
  const sharp = processor || await imageProcessor();
  const pipeline = sharp(input, { limitInputPixels: 16000000, animated: false, failOn: 'warning' });
  let meta;
  try { meta = await pipeline.metadata(); } catch { fail('图片文件无效'); }
  if (!['jpeg', 'png', 'webp'].includes(meta.format) || (meta.pages || 1) > 1) fail('只支持静态 JPEG、PNG、WebP 图片');
  if(!meta.width||!meta.height||meta.width>640||meta.height>640)fail('图片宽高不能超过640像素，请裁剪后上传',413);
  const variants = {};
  const presets={detail:{size:640,quality:50,budget:49999},list:{size:320,quality:52,budget:30*1024},avatar:{size:96,quality:48,budget:6*1024}};
  for (const [kind,preset] of Object.entries(presets)) {
    let output;
    const attempts=[{size:preset.size,quality:preset.quality},{size:preset.size,quality:preset.quality-10},{size:preset.size,quality:preset.quality-20},{size:Math.round(preset.size*.8),quality:preset.quality-20},{size:Math.round(preset.size*.64),quality:preset.quality-20}];
    for (const {size,quality} of attempts) {
      output=await pipeline.clone().rotate().resize({width:size,height:size,fit:'inside',withoutEnlargement:true}).jpeg({quality,mozjpeg:true}).toBuffer();
      if(output.length<=preset.budget)break;
    }
    if(output.length>preset.budget)fail('图片压缩后仍过大，请换一张像素更小的图片',413);
    variants[kind]=output;
  }
  return variants;
}

// Track exclusive opens, so partial writes are removed while old files are preserved.
export async function writeImageFile(destination, output, created) {
  const handle = await open(destination, 'wx', 0o644);
  created.push(destination);
  try { await handle.writeFile(output); } finally { await handle.close(); }
}
export async function removeImageFiles(created) {
  await Promise.all(created.map(file => unlink(file).catch(() => {})));
}

export function createImageUploader({ transaction, directory = process.env.IMAGE_DIR || '/data/images', publicBaseUrl = process.env.PUBLIC_BASE_URL,
  encode = encodeImageVariants, freeSpace = async dir => { const disk = await statfs(dir); return disk.bavail * disk.bsize; } }) {
  let activeUploads = 0;
  return async function uploadImages(user, input) {
    if (activeUploads >= 2) fail('图片处理繁忙，请稍后重试', 429);
    activeUploads++;
    const created = [];
    try {
      if (!input?.length || input.length > MAX_IMAGE_BYTES) fail('图片必须小于 50 KB', 413);
      // A short read rejects already exhausted accounts before expensive encoding.
      // The locked check below remains authoritative for concurrent uploads.
      const quota = await transaction(async db => (await db.query(`SELECT coalesce(sum(bytes+coalesce(list_bytes,0)+coalesce(avatar_bytes,0)),0) total,
        count(*) FILTER(WHERE created_at>now()-interval '24 hours') daily FROM images WHERE user_id=$1`, [user.id])).rows[0], true);
      if (Number(quota.daily) >= 40 || Number(quota.total) >= 100 * 1024 * 1024) fail('图片上传配额已用完', 429);
      const variants = await encode(input);
      const totalBytes = Object.values(variants).reduce((sum, output) => sum + output.length, 0);
      const id = randomUUID();
      const filenames = { detail: `${id}.jpg`, list: `${id}-list.jpg`, avatar: `${id}-avatar.jpg` };
      await mkdir(directory, { recursive: true });
      if (await freeSpace(directory) < 5 * 1024 * 1024 * 1024 + totalBytes) fail('图片存储空间暂时不足，请联系管理员', 507);
      return await transaction(async db => {
        const owner = await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [user.id]);
        if (!owner.rows.length) fail('用户不存在', 403);
        const { rows } = await db.query(`SELECT coalesce(sum(bytes+coalesce(list_bytes,0)+coalesce(avatar_bytes,0)),0) total,
          count(*) FILTER(WHERE created_at>now()-interval '24 hours') daily FROM images WHERE user_id=$1`, [user.id]);
        if (Number(rows[0].daily) >= 40 || Number(rows[0].total) + totalBytes > 100 * 1024 * 1024) fail('图片上传配额已用完', 429);
        for (const kind of ['detail', 'list', 'avatar']) await writeImageFile(path.join(directory, filenames[kind]), variants[kind], created);
        await db.query(`INSERT INTO images(id,user_id,filename,bytes,list_filename,list_bytes,avatar_filename,avatar_bytes)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, user.id, filenames.detail, variants.detail.length, filenames.list, variants.list.length, filenames.avatar, variants.avatar.length]);
        return { url: `${publicBaseUrl}/images/${filenames.detail}`, bytes: variants.detail.length,
          listUrl: `${publicBaseUrl}/images/${filenames.list}`, avatarUrl: `${publicBaseUrl}/images/${filenames.avatar}` };
      });
    } catch (error) { await removeImageFiles(created); throw error; }
    finally { activeUploads--; }
  };
}
let uploaderPromise;
export async function upload(user, input) {
  uploaderPromise ||= import('./db.js').then(({ transaction }) => createImageUploader({ transaction }));
  return (await uploaderPromise)(user, input);
}
