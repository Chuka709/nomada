import { loadNotes, saveNotes } from './files.ts';
import { runNote } from './notes.ts';

const dir = process.env['STATUS_DATA_DIR'] ?? 'data';
try {
  const args = process.argv.slice(2);
  const notes = await loadNotes(dir);
  const out = runNote(notes, args, Date.now());
  if (args[0] !== 'list') await saveNotes(dir, notes);
  console.log(out);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
