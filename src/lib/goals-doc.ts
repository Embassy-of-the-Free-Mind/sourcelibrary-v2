/**
 * Goals proposal (/admin/lauras-2027-goals): a year's goals for Source Library, for the team.
 *
 * Renderer only, like src/lib/work-record.ts: v3 is mirrored to a public repo, so the proposal itself
 * lives in one ops_reports document (`goals:<id>`), pushed through POST /api/admin/goals.
 */
import { getDb } from '@/lib/mongodb';

export interface GoalsList { title: string; line?: string; items: string[] }

export interface Goal {
  title: string;
  /** One line for the overview at the top. */
  short: string;
  aim: string;
  outcomes?: string[];
  steps?: { title: string; line: string }[];
  special?: { heading: string; pages: string[]; note?: string };
  allPages?: string[];
  strands?: GoalsList[];
  flow?: { tell: string[]; how: string; where: string[] };
  tools?: GoalsList[];
}

export interface GoalsDoc {
  title: string;
  lede: string;
  goals: Goal[];
  footer?: string;
}

export const GOALS_TYPE = 'goals';

export async function getGoalsDoc(id: string): Promise<GoalsDoc | null> {
  const db = await getDb();
  const doc = await db
    .collection<{ _id: string; type: string; doc: GoalsDoc }>('ops_reports')
    .findOne({ _id: `${GOALS_TYPE}:${id}`, type: GOALS_TYPE });
  return doc?.doc ?? null;
}
