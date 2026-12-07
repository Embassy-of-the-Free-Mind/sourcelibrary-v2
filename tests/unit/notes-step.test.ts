import { describe, it, expect } from 'vitest';
import {
  NOTES_STEP_PROMPT, NOTES_STEP_MD5, NOTES_STEP_SOURCE, md5, parseNotesStep, runNotesStep, notesStepRequest, promptWritesNoNotes,
} from '../../scripts/lib/notes-step.mjs';
import { NOTES_STEP_V3, NOTES_STEP_V3_MD5 } from '../../scripts/eval/notes-step-7965/lib.mjs';
import { translationLayers, layerMarkup, annotationsInsertOp } from '../../scripts/lib/translation-text.mjs';
import { resolveAnchor } from '../../scripts/lib/annotation-layer.mjs';
import { contentHash } from '../../scripts/lib/write-provenance.mjs';

// #1434 step 2: the notes step as a pipeline writer. v3's prompt, moved from the eval harness byte for byte.

describe('the prompt', () => {
  it('is notes-step/v3 as measured (same text and md5 as the eval built it)', () => {
    expect(NOTES_STEP_PROMPT).toBe(NOTES_STEP_V3);
    expect(md5(NOTES_STEP_PROMPT)).toBe(NOTES_STEP_MD5);
    expect(NOTES_STEP_MD5).toBe(NOTES_STEP_V3_MD5);
    expect(NOTES_STEP_SOURCE).toBe('notes-step/v3');
  });
  it('numbers the English and carries the previous page\'s notes', () => {
    const p = notesStepRequest({ ocr: 'Lorem.', translation: 'One. Two.', prevNotes: [{ type: 'definition', anchor: 'opus', body: 'the Work' }], sourceLanguage: 'Latin', sourceWork: 'Title: T' });
    expect(p.startsWith(NOTES_STEP_PROMPT)).toBe(true);
    expect(p).toContain('⟦1⟧ One. ⟦2⟧ Two.');
    expect(p).toContain('- [definition] on "opus": the Work');
    expect(p).toContain('<<<BEGIN>>>');
  });
});

const TEXT = 'The prima materia must be purified. Then the prima materia is calcined, as Hermes says in the Tabula.';
const reply = (anns: object[]) => JSON.stringify({ annotations: anns });

describe('parseNotesStep: every stored anchor resolves', () => {
  it('stores resolved anchors in the layer shape, and the reader composes them', () => {
    const r = parseNotesStep(reply([
      { type: 'definition', s: 2, anchor: 'prima materia', body: 'first matter' },
      { type: 'note', s: 2, anchor: 'Hermes', body: 'Hermes Trismegistus' },
      { type: 'original', s: 2, anchor: 'the Tabula', body: 'original: "Tabula smaragdina"' },
    ]), TEXT);
    expect(r.ok).toBe(true);
    expect(r.annotations).toHaveLength(3);
    for (const a of r.annotations) {
      const at = resolveAnchor(TEXT, { exact: a.exact, prefix: a.prefix, suffix: a.suffix, start: a.start, end: a.end });
      expect(at && TEXT.slice(at.start, at.end)).toBe(a.exact);
      expect(a).toMatchObject({ kind: 'commentary', tag: 'note' });
    }
    // the definition went to the sentence named (the second "prima materia"), not the first
    expect(r.annotations[0].start).toBe(TEXT.lastIndexOf('prima materia'));
    const m = layerMarkup(TEXT, r.annotations);
    expect(m).toContain('Hermes <note>Hermes Trismegistus</note>');
  });
  it('drops a note whose anchor is not in the English, and keeps the rest', () => {
    const r = parseNotesStep(reply([
      { type: 'original', s: 1, anchor: 'materia prima purganda', body: 'x' },
      { type: 'note', s: 2, anchor: 'Hermes', body: 'y' },
    ]), TEXT);
    expect(r.annotations.map((a: { exact: string }) => a.exact)).toEqual(['Hermes']);
    expect(r.dropped).toEqual([{ type: 'original', anchor: 'materia prima purganda', why: 'not found' }]);
  });
  it('refuses a reply that is not the JSON asked for', () => {
    expect(parseNotesStep('Here are the notes: none', TEXT)).toMatchObject({ ok: false, annotations: [] });
    expect(parseNotesStep(reply([]), TEXT)).toMatchObject({ ok: true, annotations: [] });
  });
});

// ── a small in-memory Mongo, enough for the writer ──
type Doc = Record<string, any>;
const get = (d: Doc, k: string) => k.split('.').reduce((o, p) => (o == null ? o : o[p]), d as any);
const matches = (d: Doc, f: Doc) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && '$in' in v ? (v.$in as unknown[]).includes(get(d, k)) : get(d, k) === v));
function fakeDb(data: Record<string, Doc[]>) {
  const col = (name: string) => {
    const rows = (data[name] ??= []);
    const cursor = (f: Doc) => {
      const found = () => rows.filter((d) => matches(d, f));
      const c = { sort: (s: Doc) => ({ toArray: async () => { const [[k, dir]] = Object.entries(s); return found().sort((a, b) => (a[k] > b[k] ? dir : -dir)); } }), toArray: async () => found() };
      return c;
    };
    return {
      find: (f: Doc) => cursor(f),
      findOne: async (f: Doc) => rows.find((d) => matches(d, f)) ?? null,
      bulkWrite: async (ops: Doc[]) => {
        for (const { updateOne: u } of ops) {
          expect(Object.keys(u.update)).toEqual(['$setOnInsert']); // never $set: an existing doc is never touched
          if (!rows.some((d) => matches(d, u.filter))) rows.push({ ...u.update.$setOnInsert });
        }
      },
    };
  };
  return { collection: col, data };
}
const page = (n: number, data: string, prompt_name = 'Plain Translation') => {
  const l = translationLayers(data, { promptVersion: 22 });
  return { id: `p${n}`, book_id: 'b1', page_number: n, ocr: { data: `ocr ${n}` }, translation: { data, text: l.text, text_from: l.text_from, prompt_name } };
};

describe('runNotesStep', () => {
  const setup = () => fakeDb({
    pages: [page(1, 'The opus begins here.'), page(2, 'The opus ends. Hermes speaks.'), page(3, 'Inline <note>a note</note> page.', 'Standard Translation')],
    books: [{ id: 'b1', language: 'Latin', title: 'T' }],
  });
  const answers = (calls: string[]) => async (prompt: string) => {
    calls.push(prompt);
    return prompt.includes('⟦1⟧ The opus begins')
      ? { answer: reply([{ type: 'definition', s: 1, anchor: 'opus', body: 'the Work' }]), usage: { output_tokens: 10 }, calls: 1 }
      : { answer: reply([{ type: 'note', s: 2, anchor: 'Hermes', body: 'Hermes Trismegistus' }]), calls: 1 };
  };

  it('writes one doc per page and run, for PLAIN pages only, and the next page sees the notes just written', async () => {
    const db = setup(); const calls: string[] = [];
    const t = await runNotesStep(db, ['p2', 'p1', 'p3'], { runId: 'r1', apply: true, call: answers(calls), log: () => {} });
    expect(t).toMatchObject({ noted: 2, notes: 2, skipped: { 'prompt writes its own notes': 1 }, stopped: null });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('- [definition] on "opus": the Work'); // page 2 was asked with page 1's notes
    const docs = db.data.page_annotations;
    expect(docs).toHaveLength(2);
    for (const d of docs) {
      const p = db.data.pages.find((x) => x.id === d.page_id)!;
      expect(d).toMatchObject({ source: 'notes-step/v3', run_id: 'r1', data_hash: contentHash(p.translation.data), prompt_md5: NOTES_STEP_MD5 });
      expect(layerMarkup(p.translation.text, d.annotations)).not.toBeNull();
    }
  });

  it('a second run pays nothing for a page already noted, and never overwrites', async () => {
    const db = setup();
    await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: true, call: answers([]), log: () => {} });
    const before = JSON.stringify(db.data.page_annotations);
    const calls: string[] = [];
    const t = await runNotesStep(db, ['p1', 'p2'], { runId: 'r2', apply: true, call: answers(calls), log: () => {} });
    expect(calls).toHaveLength(0);
    expect(t.skipped).toEqual({ 'already noted': 2 });
    expect(JSON.stringify(db.data.page_annotations)).toBe(before);
  });

  it('re-notes a page whose English changed (a seam edit), as a new doc beside the old one', async () => {
    const db = setup();
    await runNotesStep(db, ['p1'], { runId: 'r1', apply: true, call: answers([]), log: () => {} });
    Object.assign(db.data.pages[0], page(1, 'The opus begins here, again.'));
    await runNotesStep(db, ['p1'], { runId: 'r2', apply: true, call: answers([]), log: () => {} });
    const docs = db.data.page_annotations.filter((d) => d.page_id === 'p1');
    expect(docs.map((d) => d.run_id)).toEqual(['r1', 'r2']);
    expect(new Set(docs.map((d) => d.data_hash)).size).toBe(2);
  });

  it('the insert op leaves an existing doc under the same key byte for byte', () => {
    const op = annotationsInsertOp({ page_id: 'p1', source: NOTES_STEP_SOURCE, run_id: 'r1', data_hash: 'h', annotations: [] });
    expect(op.updateOne.upsert).toBe(true);
    expect(Object.keys(op.updateOne.update)).toEqual(['$setOnInsert']);
  });

  it('stops on quota, writes nothing in a dry run', async () => {
    const db = setup();
    const t = await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: true, call: async () => ({ cls: 'quota' }), log: () => {} });
    expect(t.stopped).toMatch(/quota/);
    expect(db.data.page_annotations ?? []).toHaveLength(0);
    const dry = await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: false, call: answers([]), log: () => {} });
    expect(dry.noted).toBe(2);
    expect(db.data.page_annotations ?? []).toHaveLength(0);
  });

  it('is selected only by a notes-free prompt name', () => {
    expect(promptWritesNoNotes({ prompt_name: 'Plain Translation' })).toBe(true);
    expect(promptWritesNoNotes({ prompt_name: 'Standard Translation' })).toBe(false);
    expect(promptWritesNoNotes(null)).toBe(false);
  });
});

describe('owed pages', () => {
  it('a quota stop hands back the pages not reached, and the list round-trips through its file', async () => {
    const { readOwed, writeOwed } = await import('../../scripts/lib/notes-step.mjs');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'owed-')), 'owed.txt');
    expect(readOwed(f)).toEqual([]);
    const db = fakeDb({ pages: [page(1, 'The opus begins here.'), page(2, 'The opus ends. Hermes speaks.')], books: [{ id: 'b1', language: 'Latin' }] });
    const t = await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: true, call: async () => ({ cls: 'quota' }), log: () => {} });
    expect(t.left).toEqual(['p1', 'p2']);
    writeOwed(t.left, f);
    expect(readOwed(f)).toEqual(['p1', 'p2']);
    writeOwed([], f);
    expect(readOwed(f)).toEqual([]);
  });
});

describe('review fixes (#1439)', () => {
  it('the notes doc carries the page\'s own marks, so the reader keeps a printed image description and margin', async () => {
    const data = '<margin>Cap. I</margin> The opus begins here.\n\n<image-desc>A woodcut of a furnace</image-desc>';
    const db = fakeDb({ pages: [page(1, data)], books: [{ id: 'b1', language: 'Latin' }] });
    await runNotesStep(db, ['p1'], { runId: 'r1', apply: true, call: async () => ({ answer: reply([{ type: 'definition', s: 2, anchor: 'opus', body: 'the Work' }]) }), log: () => {} });
    const [d] = db.data.page_annotations;
    const p = db.data.pages[0];
    expect(d.notes).toBe(1);
    expect(d.marks).toBeGreaterThan(0);
    const m = layerMarkup(p.translation.text, d.annotations)!;
    expect(m).toContain('<margin>Cap. I</margin>');
    expect(m).toContain('A woodcut of a furnace');
    expect(m).toContain('opus <note>the Work</note>');
  });

  it('a failed reply stays owed; a later quota stop keeps it', async () => {
    const db = fakeDb({ pages: [page(1, 'The opus begins here.'), page(2, 'The opus ends. Hermes speaks.')], books: [{ id: 'b1', language: 'Latin' }] });
    let n = 0;
    const t = await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: true, call: async () => (n++ === 0 ? { answer: 'not json at all' } : { cls: 'quota' }), log: () => {} });
    expect(t.left).toEqual(['p1', 'p2']);
    expect(t.failed).toEqual({ 'not JSON': 1 });
  });
});
