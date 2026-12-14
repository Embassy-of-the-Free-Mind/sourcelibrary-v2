import { describe, it, expect } from 'vitest';
import { pageReportState } from '@/lib/page-report-status';

// What a reader is told about a report on a page (v3#2307). The cases that matter are the ones where a wrong
// line would mislead: a report shown as "fixed" when nothing changed, or as "not checked" after a repair.
const reported = '2026-12-02T13:15:30.000Z';

describe('pageReportState', () => {
  it('an untouched report reads as not checked yet', () => {
    expect(pageReportState({ created_at: reported })).toEqual({ state: 'open' });
  });

  it('text revised after the report reads as revised (not corrected), with no one marking it', () => {
    expect(pageReportState({ created_at: reported }, '2026-12-03T13:19:40.000Z'))
      .toEqual({ state: 'revised', at: '2026-12-03T13:19:40.000Z' });
  });

  it('text revised BEFORE the report is not a correction', () => {
    expect(pageReportState({ created_at: reported }, '2026-11-24T16:10:10.000Z')).toEqual({ state: 'open' });
  });

  it('confirmed stays confirmed until the text changes, then reads as revised', () => {
    const row = { created_at: reported, page_outcome: 'confirmed', page_outcome_at: '2026-12-11T10:00:00.000Z' };
    expect(pageReportState(row, null)).toEqual({ state: 'confirmed' });
    expect(pageReportState(row, '2026-12-12T09:00:00.000Z')).toEqual({ state: 'revised', at: '2026-12-12T09:00:00.000Z' });
  });

  it('only a person marking it fixed makes the line say corrected', () => {
    const row = { created_at: reported, page_outcome: 'fixed', page_outcome_at: '2026-12-05T00:00:00.000Z' };
    expect(pageReportState(row, null)).toEqual({ state: 'fixed', at: '2026-12-05T00:00:00.000Z' });
    expect(pageReportState(row, '2026-12-03T13:19:40.000Z')).toEqual({ state: 'fixed', at: '2026-12-03T13:19:40.000Z' });
  });

  it('checked with no problem keeps that answer even if the text later changes', () => {
    const row = { created_at: reported, addressed: true, page_outcome: 'no_problem_found', page_outcome_at: '2026-12-03T09:00:00.000Z' };
    expect(pageReportState(row, '2026-12-20T00:00:00.000Z')).toEqual({ state: 'no_problem_found', at: '2026-12-03T09:00:00.000Z' });
  });

  it('closed with no outcome and no revision says only that it was looked into', () => {
    expect(pageReportState({ created_at: reported, addressed: true, addressed_at: '2026-12-04T00:00:00.000Z' }, null))
      .toEqual({ state: 'looked_into', at: '2026-12-04T00:00:00.000Z' });
  });

  it('an unknown outcome value is ignored, not shown', () => {
    expect(pageReportState({ created_at: reported, page_outcome: 'banana' })).toEqual({ state: 'open' });
  });
});
