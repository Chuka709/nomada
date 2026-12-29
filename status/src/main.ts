import { runChecks } from './checks.ts';
import { readConfig } from './config.ts';
import { loadHistory, loadNotes, saveHistory } from './files.ts';
import { record } from './history.ts';
import type { Note } from './notes.ts';
import { serve } from './server.ts';

const config = readConfig(process.env);
const log = (text: string): void => {
  console.log(`${new Date().toISOString()} ${text}`);
};
const history = await loadHistory(config.dataDir, log);
let notes: Note[] = [];

async function tick(): Promise<void> {
  const before = { ...history.states };
  record(history, await runChecks(config), Date.now(), config.intervalS);
  for (const [id, s] of Object.entries(history.states)) if (s !== (before as Record<string, string>)[id]) log(`${id}: ${s}`);
  try {
    await saveHistory(config.dataDir, history);
  } catch (err) {
    log(`түүх хадгалагдсангүй: ${String(err)}`);
  }
}

const server = await serve(config, {
  history,
  // Уншиж чадахгүй бол сүүлд уншсан нь харагдана.
  notes: async () => {
    try {
      notes = await loadNotes(config.dataDir);
    } catch (err) {
      log(`тайлбар уншигдсангүй: ${String(err)}`);
    }
    return notes;
  },
});
log(`http://${config.host}:${config.port} — ${config.intervalS} сек тутам шалгана`);

let timer: NodeJS.Timeout | undefined;
let stopping = false;
async function loop(): Promise<void> {
  const at = Date.now();
  await tick();
  if (!stopping) timer = setTimeout(() => void loop(), Math.max(1_000, at + config.intervalS * 1_000 - Date.now()));
}
const stop = (): void => {
  stopping = true;
  clearTimeout(timer);
  server.close();
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
await loop();
