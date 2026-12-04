import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { defaultDatabasePath } from './config.mjs';

async function backupDatabase() {
  if (process.argv.length > 3) throw new Error('Usage: npm run backup -- [destination.sqlite]');
  if (process.env.DATABASE_URL && !process.env.DB_PATH) {
    throw new Error('Use your PostgreSQL provider’s backup tools for the hosted database.');
  }

  const source = await realpath(process.env.DB_PATH || defaultDatabasePath);
  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const requested = process.argv[2] || join(dirname(source), 'backups', `leafline-${timestamp}.sqlite`);
  await mkdir(dirname(requested), { recursive: true });
  const folder = await realpath(dirname(requested));
  const destination = join(folder, basename(requested));
  const comparePath = (path) => process.platform === 'win32' ? path.toLowerCase() : path;
  const activeFiles = ['', '-wal', '-shm', '-journal'].map((suffix) => comparePath(source + suffix));
  if (activeFiles.includes(comparePath(destination))) {
    throw new Error('Choose a destination outside the active database files.');
  }

  const existing = await lstat(destination).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) throw new Error(`Backup destination already exists: ${destination}`);

  const stagingFile = join(folder, `.leafline-backup-${randomUUID()}.tmp`);
  const staging = await open(stagingFile, 'wx', 0o600);
  try {
    await staging.close();
    const database = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
    try {
      await backup(database, stagingFile);
    } finally {
      database.close();
    }

    const snapshot = new DatabaseSync(stagingFile);
    try {
      const { journal_mode: journalMode } = snapshot.prepare('PRAGMA journal_mode = DELETE').get();
      const { quick_check: integrity } = snapshot.prepare('PRAGMA quick_check(1)').get();
      if (journalMode !== 'delete' || integrity !== 'ok') {
        throw new Error('The backup failed SQLite verification.');
      }
    } finally {
      snapshot.close();
    }

    // Publish the complete backup atomically without replacing a concurrently created file.
    await link(stagingFile, destination);
  } finally {
    await unlink(stagingFile);
  }
  console.log(destination);
}

try {
  await backupDatabase();
} catch (error) {
  console.error(`Leafline backup failed: ${error.message}`);
  process.exitCode = 1;
}
