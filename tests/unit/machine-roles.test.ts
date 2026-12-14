/**
 * scripts/maintenance/machine-roles.mjs (v3 #2154): what runs on each box, beside what machines.json says.
 * What must hold: Ubuntu's own units never count; a unit the row's text names is not drift, a unit it does not
 * name is; a job's own issue-named unit is listed apart, never drift; and every Source Library row carries the
 * two fields the role table prints (if_down, backup), so a new row cannot leave the incident table blank.
 *
 * PRIOR ART: tests/unit/machines.test.ts pins the registry's loader and truth check; this pins the role probe.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
// @ts-expect-error plain .mjs
import { parseProbe, drift, isJobUnit, unitStem, render } from '../../scripts/maintenance/machine-roles.mjs';

const REG = JSON.parse(readFileSync(path.resolve(__dirname, '../../infrastructure/machines.json'), 'utf8'));

const PROBE_OUT = [
  '@host sl-db-1 16 30 55%',
  '@services mongod.service mongot.service pbm-agent.service ssh.service systemd-journald.service sl-follower-record.service',
  '@timers sl-alarms.timer apt-daily.timer masters-box2-1818-report.timer',
  '@slices system.slice sl-web.slice',
  '@cron ',
  '@cronlines 0',
  '@docker ',
  '@listen mongod:27017/lo',
].join('\n');

describe('machine-roles', () => {
  it('parses a probe and drops the base units', () => {
    const p = parseProbe(PROBE_OUT);
    expect(p.host).toBe('sl-db-1');
    expect(p.services).toEqual(['mongod.service', 'mongot.service', 'pbm-agent.service', 'sl-follower-record.service']);
    expect(p.timers).toEqual(['sl-alarms.timer', 'masters-box2-1818-report.timer']);
    expect(p.slices).toEqual(['sl-web.slice']);
  });

  it('drift: a unit the row never names; job units and named units are not drift', () => {
    const row = { role: 'MongoDB member', runs: 'mongod, mongot, pbm-agent, sl-alarms' };
    expect(drift(row, parseProbe(PROBE_OUT))).toEqual(['sl-follower-record', 'sl-web']);
    expect(isJobUnit('masters-box2-1818-report')).toBe(true);
    expect(isJobUnit('sl-web-deploy')).toBe(false);
    expect(unitStem('sl-web@3101.service')).toBe('sl-web');
    expect(unitStem('actions.runner.Org-repo.gex45-1.service')).toBe('runner');
  });

  it('every Source Library row has if_down and backup', () => {
    for (const m of REG.machines) {
      expect(m.if_down, m.name).toBeTruthy();
      expect(m.backup, m.name).toBeTruthy();
    }
  });

  it('renders one table row per machine and writes no address', () => {
    const md = render(REG, { 'sl-db-1': { ...parseProbe(PROBE_OUT), drift: ['sl-follower-record'] } }, '2026-12-10 22:00 UTC');
    for (const m of REG.machines) expect(md).toContain(`| \`${m.name}\` |`);
    expect(md).toContain('**Not in the registry:** `sl-follower-record`');
    expect(md).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  });
});
