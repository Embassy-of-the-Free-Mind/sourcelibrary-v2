// agy-guard.sh releases a Google account it flagged as suspended ("violation of Terms of Service", v3 #182) only on
// evidence: a clean model call that STARTED after the last probe. A window with no calls in it is not evidence. On
// 2026-12-03 the one job on a login stopped calling when it was suspended; 36 minutes later the guard read the
// empty window as "lifted", paged "works again", and let two calls into the suspended account.
// Runs the real script with a stub CLI that writes the call log the real CLI would.
// PRIOR ART: tests/unit/agy-guard-token-keep.test.ts — same shape (real script, stub CLI), for the login token.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/workers/agy-guard.sh');
const has = (bin: string) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0;
const MIN = 60_000;

const CLEAN = 'SEND_USER_CASCADE_MESSAGE_LATENCY latency breakdown\nCLI store manager shutting down\n';
const TOS = 'SEND_USER_CASCADE_MESSAGE_LATENCY latency breakdown\nPERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service.\nPrint mode: run ended with error and no response\nCLI store manager shutting down\n';

const setup = ({ probe = true } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agytos-'));
  const logdir = path.join(root, '.gemini/antigravity-cli/log');
  fs.mkdirSync(logdir, { recursive: true });
  const tos = path.join(root, 'q/tos');
  const ran = path.join(root, 'ran.log');
  const pages = path.join(root, 'pages.log');
  const real = path.join(root, 'agy-stub');
  // The stub is the CLI: a model call leaves one log, named by its start time, holding what Google answered.
  fs.writeFileSync(real, ['#!/bin/sh', 'for a in "$@"; do [ "$a" = /quota ] && exit 0; done', 'echo "$STUB_NAME" >> "$STUB_RAN"',
    'if [ "$STUB_REPLY" = tos ]; then cat "$STUB_TOS_BODY" > "$STUB_LOGDIR/cli-$STUB_NAME.log"; else cat "$STUB_CLEAN_BODY" > "$STUB_LOGDIR/cli-$STUB_NAME.log"; fi', ''].join('\n'), { mode: 0o755 });
  const ntfy = path.join(root, 'ntfy-stub.sh');
  fs.writeFileSync(ntfy, '#!/bin/sh\necho "$2" >> "$NTFY_PAGES"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'tos-body'), TOS);
  fs.writeFileSync(path.join(root, 'clean-body'), CLEAN);
  const env = { ...process.env, HOME: root, AGY_HOME: '', AGY_REAL: real, AGY_GUARD_DIR: path.join(root, 'q/heavy'), AGY_SLOT_DIR: path.join(root, 'q/slots'),
    AGY_TOS_DIR: tos, AGY_TOS_PROBE_MIN: probe ? '15' : '', AGY_NTFY_SH: ntfy, NTFY_PAGES: pages, STUB_RAN: ran, STUB_LOGDIR: logdir, STUB_TOS_BODY: path.join(root, 'tos-body'), STUB_CLEAN_BODY: path.join(root, 'clean-body') };
  /** One print-mode call through the guard. `name` is the log's start stamp; `reply` is what Google answers if it runs. */
  const call = (name: string, reply: 'tos' | 'clean') => spawnSync('bash', [SCRIPT, '-p', 'hi', '--model', 'gemini-3.8-flash-low'], { encoding: 'utf8', env: { ...env, STUB_NAME: name, STUB_REPLY: reply } });
  const quota = () => spawnSync('bash', [SCRIPT, '-p', '/quota', '--output-format', 'json'], { encoding: 'utf8', env: { ...env, STUB_NAME: 'quota', STUB_REPLY: 'clean' } });
  const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : []);
  const age = (f: string, minutes: number) => { const t = new Date(Date.now() - minutes * MIN); fs.utimesSync(f, t, t); };
  const log = (name: string) => path.join(logdir, `cli-${name}.log`);
  const flagged = () => fs.existsSync(path.join(tos, 'main.suspended'));
  /** The account is suspended and its one job has gone quiet: the bad replies are older than the 30-minute window. */
  const suspendedThenQuiet = () => {
    fs.writeFileSync(log('20261203_220416'), TOS);
    expect(call('20261203_220418', 'tos').status).toBe(0);          // sees the reply, flags the account, runs as the probe
    expect(call('20261203_220424', 'tos').status).toBe(75);         // refused: the probe has been used
    expect(flagged()).toBe(true);
    for (const n of ['20261203_220416', '20261203_220418']) age(log(n), 40);
    age(path.join(tos, 'main.probe'), 20);
  };
  return { call, quota, lines, age, log, flagged, suspendedThenQuiet, ran, pages, tos };
};

// The default since 2026-12-07 (Derek: "stop hitting the suspended accounts"): a flagged account gets nothing from the
// box, not a probe and not a /quota read, until someone removes the flag by hand after Google grants the appeal.
describe('agy-guard sends nothing to a suspended account by default (v3 #182)', () => {
  it('refuses the call that first sees the ToS reply, and every call after it, without probing', () => {
    const { call, lines, log, flagged, ran } = setup({ probe: false });
    fs.writeFileSync(log('20261203_220416'), TOS);
    expect(call('20261203_220418', 'tos').status).toBe(75);
    expect(flagged()).toBe(true);
    const later = call('20261203_224057', 'clean');
    expect(later.status).toBe(75);
    expect(later.stderr).toContain('released by hand');
    expect(lines(ran)).toEqual([]);                                  // nothing reached the CLI
  });

  it('refuses a /quota read on a flagged account and passes one on an unflagged account', () => {
    const { quota, flagged, tos } = setup({ probe: false });
    expect(quota().status).toBe(0);
    fs.mkdirSync(tos, { recursive: true });
    fs.writeFileSync(path.join(tos, 'main.suspended'), '2026-12-05T23:16:00Z\n');
    expect(flagged()).toBe(true);
    expect(quota().status).toBe(75);
  });

  it('lets calls through again once the flag is removed by hand', () => {
    const { call, lines, tos } = setup({ probe: false });
    fs.mkdirSync(tos, { recursive: true });
    fs.writeFileSync(path.join(tos, 'main.suspended'), '2026-12-05T23:16:00Z\n');
    expect(call('20261207_120000', 'clean').status).toBe(75);
    fs.rmSync(path.join(tos, 'main.suspended'));
    expect(call('20261207_120100', 'clean').status).toBe(0);
    expect(lines(path.join(tos, 'main.log'))).toEqual([]);
  });
});

describe('with AGY_TOS_PROBE_MIN set, agy-guard releases a suspended account only on a clean call (v3 #182)', () => {
  it('flags the account on the first ToS reply, lets one probe through, and refuses the next call', () => {
    const { call, lines, log, flagged, ran, tos } = setup();
    fs.writeFileSync(log('20261203_220416'), TOS);
    const probe = call('20261203_220418', 'tos');
    expect(probe.status).toBe(0);
    expect(flagged()).toBe(true);
    const refused = call('20261203_220424', 'tos');
    expect(refused.status).toBe(75);
    expect(refused.stderr).toContain("suspended by Google for 'violation of Terms of Service'");
    expect(lines(ran)).toEqual(['20261203_220418']);                 // the refused call never reached the CLI
    expect(lines(path.join(tos, 'main.log')).map((l) => l.split(' ')[1])).toEqual(['suspended']);
  });

  it('does not release it because the window went quiet: the next call is one probe, and the rest stay refused', () => {
    const { call, lines, flagged, suspendedThenQuiet, ran, pages, tos } = setup();
    suspendedThenQuiet();
    expect(call('20261203_224057', 'tos').status).toBe(0);           // the 22:40 call: a probe, not a release
    expect(flagged()).toBe(true);
    expect(call('20261203_224100', 'tos').status).toBe(75);          // on 12-03 this one went through too
    expect(lines(ran)).toEqual(['20261203_220418', '20261203_224057']);
    expect(lines(path.join(tos, 'main.log')).some((l) => l.includes(' lifted'))).toBe(false);
    if (has('timeout')) expect(lines(pages).filter((t) => t.includes('works again'))).toEqual([]);
  });

  it('releases it when a call started after the probe comes back clean', () => {
    const { call, lines, age, log, flagged, suspendedThenQuiet, pages, tos } = setup();
    suspendedThenQuiet();
    expect(call('20261203_224057', 'clean').status).toBe(0);         // the probe, answered normally
    expect(flagged()).toBe(true);                                    // a call cannot see its own answer
    age(path.join(tos, 'main.probe'), 0.5);                          // the probe's log is the newer of the two
    fs.utimesSync(log('20261203_224057'), new Date(), new Date());
    expect(call('20261203_224130', 'clean').status).toBe(0);
    expect(flagged()).toBe(false);
    expect(lines(path.join(tos, 'main.log')).at(-1)).toContain('lifted cli-20261203_224057.log');
    if (has('timeout')) expect(lines(pages).filter((t) => t.includes('works again'))).toHaveLength(1);
  });

  it('does not count a clean call that was already running when the probe was let through', () => {
    const { call, age, log, flagged, suspendedThenQuiet, tos } = setup();
    suspendedThenQuiet();
    // Started at 22:04:10, before the probe's newest log (22:04:18), and answered before the suspension landed; its
    // log was last written after the probe file, so a check on file time alone would take it for a release.
    fs.writeFileSync(log('20261203_220410'), CLEAN);
    age(log('20261203_220410'), 18);
    expect(call('20261203_224057', 'tos').status).toBe(0);           // still only a probe
    expect(flagged()).toBe(true);
    expect(fs.readFileSync(path.join(tos, 'main.probe'), 'utf8').trim()).toBe('cli-20261203_220418.log');
  });

  it('does not count a quota read, or a call that was sent and never ended, as a clean call', () => {
    const { call, age, log, flagged, suspendedThenQuiet, tos } = setup();
    suspendedThenQuiet();
    expect(call('20261203_224057', 'tos').status).toBe(0);           // the probe: still refused by Google
    for (const n of ['20261203_220416', '20261203_220418', '20261203_224057']) age(log(n), 40);
    age(path.join(tos, 'main.probe'), 20);
    // Both started after the probe. A /quota read is never refused, and 4 of 126 carried the send mark on 12-03.
    fs.writeFileSync(log('20261203_224500'), `Print mode: running slash command /quota\n${CLEAN}`);
    // A call killed after the message went out: the send mark is written seconds before any reply.
    fs.writeFileSync(log('20261203_224600'), 'SEND_USER_CASCADE_MESSAGE_LATENCY latency breakdown\n');
    age(log('20261203_224600'), 5);
    expect(call('20261203_230000', 'tos').status).toBe(0);           // a probe again, not a release
    expect(flagged()).toBe(true);
  });
});
