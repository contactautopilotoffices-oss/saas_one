import type { Choice, Site } from '../OnboardingCaseForms';
import type { Settings } from '../OnboardingSettings';

/** One case row from GET /api/hr/onboarding (mh2_workspace). */
export type Summary = {
  id: string;
  caseId?: string | null;
  name: string;
  role?: string;
  department: string;
  location: string;
  joiningDate: string;
  phase: string;
  probationEnd?: string;
  defaultOutcome?: string;
};
export type Queue = {
  rows: Summary[];
  total: number;
  counts: Record<string, number>;
  people: Choice[];
  hrPeople?: Choice[];
  sites: Site[];
  canAdd: boolean;
  canExport: boolean;
  canConfigure: boolean;
  canSetCutoff: boolean;
  settings: Settings | null;
  settingsRevision: number;
  dashboard?: {
    cohorts: { month: string; location: string; count: number }[];
    risks: Record<string, number>;
  };
  feedback?: { department: string; responses: number; concerns: number }[];
};
export type View = 'today' | 'cases' | 'joining' | 'first' | 'probation' | 'settings';
