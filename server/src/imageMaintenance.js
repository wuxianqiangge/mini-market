import { readFile, stat, statfs } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { encodeImageVariants, writeImageFile, removeImageFiles } from './images.js';

// Opt-in maintenance only. No removal of old originals or history references.
export function createImageBackfill({ pool, transaction, directory = process.env.IMAGE_DIR || '/data/images', encode = encodeImageVariants,
  freeSpace = async dir => { const disk = await statfs(dir); return disk.bavail * disk.bsize; } }) {
  return async function backfill({ limit = 10, shouldContinue = () => true } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('图片补齐批次限 1–20 张');
    const candidates = await pool.query(`SELECT id,user_id FROM images WHERE list_filename IS NULL OR avatar_filename IS NULL ORDER BY created_at,id LIMIT $1`, [limit]);
    const result = { processed: 0, updated: 0, failed: 0, errors: [] };
    for (const candidate of candidates.rows) {
      if(!shouldContinue())break;
      result.processed++;
      const created = [];
      try {
        const updated = await transaction(async db => {
          await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [candidate.user_id]);
          const { rows } = await db.query('SELECT * FROM images WHERE id=$1 AND user_id=$2 FOR UPDATE', [candidate.id, candidate.user_id]);
          const row = rows[0];
          if (!row || (row.list_filename && row.avatar_filename)) return false;
          if (!/^[a-f0-9-]{36}\.jpg$/.test(row.filename)) throw new Error('旧图文件名无效');
          const original = path.join(directory, row.filename);
          const info = await stat(original);
          if (!info.isFile() || info.size < 1 || info.size > 204800) throw new Error('旧图文件大小无效');
          const input = await readFile(original);
          const variants = await encode(input);
          const missing = ['list', 'avatar'].filter(kind => !row[`${kind}_filename`]);
          const addedBytes = missing.reduce((sum, kind) => sum + variants[kind].length, 0);
          if (await freeSpace(directory) < 5 * 1024 * 1024 * 1024 + addedBytes) throw new Error('图片存储空间不足');
          const quota = await db.query('SELECT coalesce(sum(bytes+coalesce(list_bytes,0)+coalesce(avatar_bytes,0)),0) total FROM images WHERE user_id=$1', [row.user_id]);
          if (Number(quota.rows[0].total) + addedBytes > 100 * 1024 * 1024) throw new Error('旧图补齐超过用户图片配额');
          const id = randomUUID();
          for (const kind of missing) {
            const filename = `${id}-${kind}.jpg`;
            await writeImageFile(path.join(directory, filename), variants[kind], created);
            row[`${kind}_filename`] = filename;
            row[`${kind}_bytes`] = variants[kind].length;
          }
          await db.query('UPDATE images SET list_filename=$2,list_bytes=$3,avatar_filename=$4,avatar_bytes=$5 WHERE id=$1', [row.id, row.list_filename, row.list_bytes, row.avatar_filename, row.avatar_bytes]);
          return true;
        });
        if (updated) result.updated++;
      } catch (error) {
        await removeImageFiles(created);
        result.failed++;
        result.errors.push({ id: candidate.id, error: error.message });
      }
    }
    return result;
  };
}

export async function backfillImageVariants(options) {
  const { pool, transaction } = await import('./db.js');
  return createImageBackfill({ pool, transaction })(options);
}
