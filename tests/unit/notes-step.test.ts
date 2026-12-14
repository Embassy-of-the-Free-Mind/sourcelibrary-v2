import { describe, it, expect } from 'vitest';
import {
  NOTES_STEP_PROMPT, NOTES_STEP_MD5, NOTES_STEP_SOURCE, md5, parseNotesStep, runNotesStep, notesStepRequest, promptWritesNoNotes,
  NOTES_STEP_ENGINES, NOTES_STEP_ENGINE_DEFAULT, notesStepEngine, engineForPage,
} from '../../scripts/lib/notes-step.mjs';
import { claudeGatedTextCall, CLAUDE_USAGE_LIMIT } from '../../scripts/lib/claude-cli.mjs';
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

describe('engines.json (#2182)', () => {
  it('an engine the file marks unavailable is owed its pages and never called', async () => {
    const { loadEngines } = await import('../../scripts/lib/engines.mjs');
    // a fixture: agy unavailable whatever the committed file says, so turning agy back on turns nothing here red
    const agyOff = loadEngines(); agyOff.engines = agyOff.engines.map((e: { id: string }) => (e.id === 'agy' ? { ...e, status: 'unavailable', since: '2026-12-05', issue: 182, review_by: '2026-12-18' } : e));
    const db = fakeDb({ pages: [page(1, 'The opus begins here.'), page(2, 'The opus ends. Hermes speaks.')], books: [{ id: 'b1', language: 'Latin' }] });
    let n = 0;
    const logs: string[] = [];
    const t = await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: true, engine: 'agy', engines: agyOff, call: async () => { n++; return { cls: 'quota' }; }, log: (l: string) => logs.push(l) });
    expect(n).toBe(0);
    expect(t.left).toEqual(['p1', 'p2']);
    expect(logs[0]).toMatch(/notes-step: engine agy is unavailable since .* in infrastructure\/engines\.json; .* Its pages are owed\./);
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

// #2166: the step could only call agy, so a page Opus translated while agy was away got no notes at all.
describe('engines (#2166)', () => {
  const pages = () => {
    const by = (p: ReturnType<typeof page>, model: string) => ({ ...p, translation: { ...p.translation, model } });
    return fakeDb({ pages: [by(page(1, 'The opus begins here.'), 'claude-opus-5-5'), by(page(2, 'The opus ends. Hermes speaks.'), 'gemini-3.8-flash-low')], books: [{ id: 'b1', language: 'Latin' }] });
  };
  const ok = async (_p: string, o: { model: string }) => ({ answer: reply([]), calls: 1, model: o.model === 'sonnet' ? 'claude-sonnet-5-5' : undefined, effort: o.model === 'sonnet' ? 'low' : undefined });

  it('names its engines, defaults to auto (#2245), and refuses a name it does not know', () => {
    expect(Object.keys(NOTES_STEP_ENGINES)).toEqual(['agy', 'claude']);
    // #2245: auto was tested against NO notes (not against agy) and passed; undo is this line or NOTES_STEP_ENGINE=agy.
    expect(NOTES_STEP_ENGINE_DEFAULT).toBe('auto');
    expect(NOTES_STEP_ENGINES.claude.model).toBe('sonnet');
    expect(notesStepEngine('claude')).toBe('claude');
    expect(notesStepEngine('auto')).toBe('auto');
    expect(() => notesStepEngine('gpt')).toThrow(/unknown engine/);
  });
  it("auto gives a page the engine family that translated it", () => {
    expect(engineForPage({ translation: { model: 'claude-opus-5-5' } }, 'auto')).toBe('claude');
    expect(engineForPage({ translation: { model: 'gemini-4-hydrogen-low' } }, 'auto')).toBe('agy');
    expect(engineForPage({ translation: {} }, 'auto')).toBe('agy');
    expect(engineForPage({ translation: { model: 'gemini-4-hydrogen-low' } }, 'claude')).toBe('claude');
  });
  it('asks each engine for its own model and records the engine and the model that answered', async () => {
    const db = pages(); const asked: string[] = [];
    await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: true, engine: 'auto', call: async (p: string, o: { model: string }) => { asked.push(o.model); return ok(p, o); }, log: () => {} });
    expect(asked).toEqual(['sonnet', NOTES_STEP_ENGINES.agy.model]);
    const [a, b] = db.data.page_annotations;
    expect(a).toMatchObject({ page_id: 'p1', model: 'claude-sonnet-5-5', call: { engine: 'claude', model_requested: 'sonnet', effort: 'low' } });
    expect(b).toMatchObject({ page_id: 'p2', model: NOTES_STEP_ENGINES.agy.model, call: { engine: 'agy' } });
    expect(b.call).not.toHaveProperty('model_requested');
  });
  it('with no engine named (as cli-translate apply calls it), a Claude page goes to Sonnet and an agy page stays on agy', async () => {
    const saved = process.env.NOTES_STEP_ENGINE;
    delete process.env.NOTES_STEP_ENGINE;
    try {
      expect(notesStepEngine()).toBe('auto');
      const db = pages(); const asked: string[] = [];
      await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: true, call: async (p: string, o: { model: string }) => { asked.push(o.model); return ok(p, o); }, log: () => {} });
      expect(asked).toEqual(['sonnet', NOTES_STEP_ENGINES.agy.model]);
      expect(db.data.page_annotations.map((d: { call: { engine: string } }) => d.call.engine)).toEqual(['claude', 'agy']);
      // The undo: NOTES_STEP_ENGINE=agy in the box environment puts every page back on agy.
      process.env.NOTES_STEP_ENGINE = 'agy';
      expect(notesStepEngine()).toBe('agy');
    } finally {
      if (saved === undefined) delete process.env.NOTES_STEP_ENGINE; else process.env.NOTES_STEP_ENGINE = saved;
    }
  });
  it('under the default, a usage limit on the Claude call leaves the pages owed', async () => {
    const saved = process.env.NOTES_STEP_ENGINE;
    delete process.env.NOTES_STEP_ENGINE;
    try {
      const t = await runNotesStep(pages(), ['p1', 'p2'], { runId: 'r1', apply: true, call: async () => ({ answer: '', cls: 'quota' }), log: () => {} });
      expect(t.stopped).toMatch(/^quota at p1/);
      expect(t.left).toEqual(['p1', 'p2']);
    } finally {
      if (saved !== undefined) process.env.NOTES_STEP_ENGINE = saved;
    }
  });
  it('a quota on agy does not stop the Claude pages after it; the agy pages stay owed', async () => {
    const by = (p: ReturnType<typeof page>, model: string) => ({ ...p, translation: { ...p.translation, model } });
    const db = fakeDb({ pages: [by(page(1, 'The opus begins here.'), 'gemini-4-hydrogen-low'), by(page(2, 'The opus ends. Hermes speaks.'), 'claude-opus-5-5'), by(page(3, 'Hermes again.'), 'gemini-4-hydrogen-low')], books: [{ id: 'b1', language: 'Latin' }] });
    const asked: string[] = [];
    const t = await runNotesStep(db, ['p1', 'p2', 'p3'], { runId: 'r1', apply: true, engine: 'auto', call: async (p: string, o: { model: string }) => { asked.push(o.model); return o.model === 'sonnet' ? ok(p, o) : { answer: '', cls: 'quota' }; }, log: () => {} });
    expect(asked).toEqual([NOTES_STEP_ENGINES.agy.model, 'sonnet']); // agy is not asked again after its quota
    expect(t.stopped).toMatch(/^quota at p1/);
    expect(t.left).toEqual(['p1', 'p3']);
    expect(db.data.page_annotations.map((d: { page_id: string }) => d.page_id)).toEqual(['p2']);
  });
  it('one engine for every page when it is named, and --model replaces the engine\'s own', async () => {
    const db = pages(); const asked: string[] = [];
    await runNotesStep(db, ['p1', 'p2'], { runId: 'r1', apply: false, engine: 'claude', model: 'opus', call: async (p: string, o: { model: string }) => { asked.push(o.model); return ok(p, o); }, log: () => {} });
    expect(asked).toEqual(['opus', 'opus']);
  });
});

describe('claudeGatedTextCall: the Claude twin of the agy text call', () => {
  const env = { PATH: '/bin' };
  const res = (o: object) => ({ ok: true, text: '', usage: { input: 1, output: 2 }, costUsd: 0.01, ms: 1200, model: 'claude-sonnet-5-5', effort: 'low', error: null, ...o });
  it('returns the text between the markers in the fields a lane reads', async () => {
    const r = await claudeGatedTextCall('p', { env, call: async () => res({ text: '<<<BEGIN>>>\n{"annotations": []}\n<<<END>>>' }) });
    expect(r).toMatchObject({ answer: '{"annotations": []}', problem: null, cls: null, calls: 1, model: 'claude-sonnet-5-5', effort: 'low' });
  });
  it('says why a reply is not a clean one', async () => {
    const r = await claudeGatedTextCall('p', { env, call: async () => res({ text: 'Here you go:\n<<<BEGIN>>>\n{}\n<<<END>>>' }) });
    expect(r.cls).toBeNull();
    expect(r.problem).toBe('text outside the markers');
  });
  it('a usage limit is quota, and is not tried again', async () => {
    let n = 0;
    const r = await claudeGatedTextCall('p', { env, call: async () => { n++; return res({ ok: false, error: 'Claude AI usage limit reached|1765500000' }); } });
    expect(r.cls).toBe('quota');
    expect(n).toBe(1);
    expect(CLAUDE_USAGE_LIMIT.test("You've hit your limit")).toBe(true);
  });
  it('tries a failed or empty call again, then reports it', async () => {
    let n = 0;
    const r = await claudeGatedTextCall('p', { env, call: async () => (n++ === 0 ? res({ ok: false, error: 'exit 1' }) : res({ text: '<<<BEGIN>>>\nx\n<<<END>>>' })) });
    expect(r).toMatchObject({ answer: 'x', cls: null, calls: 2 });
    const dead = await claudeGatedTextCall('p', { env, attempts: 2, call: async () => res({ ok: false, error: 'exit 1' }) });
    expect(dead).toMatchObject({ cls: 'error', answer: '', calls: 2 });
    const blank = await claudeGatedTextCall('p', { env, attempts: 1, call: async () => res({ text: '  ' }) });
    expect(blank.cls).toBe('empty');
  });
});
