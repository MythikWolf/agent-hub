import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Tauri's app_local_data_dir() for the regular desktop client. Sandbox clients use a separate identifier.
export function desktopInventoryFile() {
  let base;
  if (process.platform === 'win32') base = process.env.LOCALAPPDATA;
  else if (process.platform === 'darwin') base = path.join(os.homedir(), 'Library', 'Application Support');
  else base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return base && path.join(base, 'dev.mythikwolf.agenthub.studio', 'detected-clients.json');
}

export async function readDesktopClients(file) {
  let raw;
  try {
    raw = file ? await readFile(file, 'utf8') : null;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    raw = null;
  }
  if (raw === null) return { available: false, checked_at: null, clients: [] };
  const { checked_at_ms: timestamp, clients } = JSON.parse(raw);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || !Array.isArray(clients) ||
      !clients.every(name => typeof name === 'string' && name.length > 0 && name.length <= 80)) {
    throw new Error('Invalid desktop inventory');
  }
  return { available: true, checked_at: new Date(timestamp).toISOString(), clients };
}
