import { randomUUID } from 'node:crypto';
import { unlink as unlinkFile } from 'node:fs/promises';
import path from 'node:path';

const safeFilename = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-(?:list|avatar))?\.jpg$/;
function boundedLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error('图片清理批次限 1–10 张');
}
function filenamesFor(row) {
  const names = [row.filename, row.list_filename, row.avatar_filename].filter(name => name != null);
  if (names.length < 1 || names.length > 3 || names.some(name => typeof name !== 'string' || !safeFilename.test(name))) throw new Error('图片删除文件名无效');
  return [...new Set(names)];
}
export const imageReferencesSql = `SELECT (
  EXISTS(SELECT 1 FROM users WHERE EXISTS(SELECT 1 FROM unnest($1::text[]) ref(filename) WHERE strpos(coalesce(avatar,''),ref.filename)>0)) OR
  EXISTS(SELECT 1 FROM goods WHERE EXISTS(SELECT 1 FROM unnest($1::text[]) ref(filename) WHERE strpos(images::text,ref.filename)>0)) OR
  EXISTS(SELECT 1 FROM orders WHERE EXISTS(SELECT 1 FROM unnest($1::text[]) ref(filename) WHERE strpos(snapshot::text,ref.filename)>0)) OR
  EXISTS(SELECT 1 FROM delivery_evidence d WHERE EXISTS(SELECT 1 FROM unnest($1::text[]) ref(filename) WHERE strpos(row_to_json(d)::text,ref.filename)>0))
) AS referenced`;

export function createImageCleanup({ pool, transaction, directory = process.env.IMAGE_DIR || '/data/images', unlink = unlinkFile }) {
  async function enqueueUnusedImages({ limit = 10, shouldContinue = () => true } = {}) {
    boundedLimit(limit);
    const result = { examined: 0, queued: 0, protected: 0, stageFailed: 0, errors: [] };
    const candidates = await pool.query(`SELECT id,user_id FROM images WHERE created_at<=statement_timestamp()-interval '24 hours'
      AND (last_cleanup_checked_at IS NULL OR last_cleanup_checked_at<=statement_timestamp()-interval '24 hours')
      ORDER BY last_cleanup_checked_at ASC NULLS FIRST,created_at,id LIMIT $1`, [limit]);
    for (const candidate of candidates.rows) {
      if(!shouldContinue())break;
      result.examined++;
      try {
        const queued = await transaction(async db => {
          // Same lock as profile/listing writes, followed by the image lock and reference recheck.
          await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [candidate.user_id]);
          const { rows } = await db.query(`SELECT * FROM images WHERE id=$1 AND user_id=$2
            AND created_at<=statement_timestamp()-interval '24 hours'
            AND (last_cleanup_checked_at IS NULL OR last_cleanup_checked_at<=statement_timestamp()-interval '24 hours') FOR UPDATE`, [candidate.id, candidate.user_id]);
          if (!rows.length) return false;
          const image = rows[0];
          await db.query('UPDATE images SET last_cleanup_checked_at=clock_timestamp() WHERE id=$1', [image.id]);
          let names;
          // Malformed metadata is protected but still rotates, rather than monopolizing each batch.
          try { names = filenamesFor(image); } catch (error) { return { error: error.message }; }
          // Check all physical filenames, including references saved directly to a historical variant URL.
          const reference = await db.query(imageReferencesSql, [names]);
          if (reference.rows[0].referenced) return false;
          await db.query('INSERT INTO image_deletion_jobs(id,image_id,filenames) VALUES($1,$2,$3::jsonb)', [randomUUID(), image.id, JSON.stringify(names)]);
          await db.query('DELETE FROM images WHERE id=$1', [image.id]);
          return true;
        });
        if (queued && typeof queued === 'object') {
          result.stageFailed++;
          result.errors.push({ id: candidate.id, error: queued.error });
        } else if (queued) result.queued++; else result.protected++;
      } catch (error) {
        result.stageFailed++;
        result.errors.push({ id: candidate.id, error: error.message });
      }
    }
    return result;
  }

  async function retryImageDeletions({ limit = 10, shouldContinue = () => true } = {}) {
    boundedLimit(limit);
    const result = { completed: 0, retryPending: 0, errors: [] };
    const candidates = await pool.query(`SELECT id FROM image_deletion_jobs WHERE completed_at IS NULL
      AND next_attempt_at<=statement_timestamp() ORDER BY next_attempt_at,created_at,id LIMIT $1`, [limit]);
    const rootDirectory = path.resolve(directory);
    for (const candidate of candidates.rows) {
      if(!shouldContinue())break;
      try {
        const status = await transaction(async db => {
          const { rows } = await db.query(`SELECT * FROM image_deletion_jobs WHERE id=$1 AND completed_at IS NULL
            AND next_attempt_at<=statement_timestamp() FOR UPDATE SKIP LOCKED`, [candidate.id]);
          if (!rows.length) return 'skipped';
          const job = rows[0];
          try {
            const names = job.filenames;
            if (!Array.isArray(names) || names.length < 1 || names.length > 3 || names.some(name => typeof name !== 'string' || !safeFilename.test(name))) throw new Error('图片删除文件名无效');
            for (const name of names) {
              const destination = path.resolve(rootDirectory, name);
              if (path.dirname(destination) !== rootDirectory) throw new Error('图片删除路径越界');
              // The metadata/job transaction committed before this retry transaction began.
              try { await unlink(destination); } catch (error) { if (error.code !== 'ENOENT') throw error; }
            }
            await db.query(`UPDATE image_deletion_jobs SET completed_at=clock_timestamp(),attempts=attempts+1,last_error=NULL WHERE id=$1`, [job.id]);
            return 'completed';
          } catch (error) {
            await db.query(`UPDATE image_deletion_jobs SET attempts=attempts+1,last_error=$2,
              next_attempt_at=clock_timestamp()+interval '1 minute' WHERE id=$1`, [job.id, String(error.message).slice(0, 500)]);
            return { error: error.message };
          }
        });
        if (status === 'completed') result.completed++;
        else if (status && typeof status === 'object') {
          result.retryPending++;
          result.errors.push({ id: candidate.id, error: status.error });
        }
      } catch (error) {
        result.retryPending++;
        result.errors.push({ id: candidate.id, error: error.message });
      }
    }
    return result;
  }

  async function cleanupUnusedImages({ limit = 10, jobLimit = 10, shouldContinue = () => true } = {}) {
    boundedLimit(limit); boundedLimit(jobLimit);
    const staged = await enqueueUnusedImages({ limit, shouldContinue });
    const files = await retryImageDeletions({ limit: jobLimit, shouldContinue });
    return { ...staged, ...files, errors: [...staged.errors, ...files.errors] };
  }
  return { enqueueUnusedImages, retryImageDeletions, cleanupUnusedImages };
}

async function infrastructure() {
  const { pool, transaction } = await import('./db.js');
  return createImageCleanup({ pool, transaction });
}
export async function cleanupUnusedImages(options) { return (await infrastructure()).cleanupUnusedImages(options); }
export async function retryImageDeletions(options) { return (await infrastructure()).retryImageDeletions(options); }
