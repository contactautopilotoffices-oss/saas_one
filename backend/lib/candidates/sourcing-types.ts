export const POSTING_CHANNELS = {
  careers: "Careers page", job_portal: "Job portal", referral: "Referral", consultant: "Consultant", other: "Other",
} as const;

export interface JobPosting {
  id: string;
  channel: keyof typeof POSTING_CHANNELS;
  channelDetail: string | null;
  postedAt: string;
  postUrl: string | null;
  postText: string;
  jdVersion: number | null;
}

export interface PositionSourcing {
  searchedAt: string | null;
  matchCount: number | null;
  completedAt: string | null;
  postings: JobPosting[];
  postingDays: number;
  postingDueAt: string | null;
  postingStatus: "no_approval" | "due" | "overdue" | "on_time" | "posted_late";
}
