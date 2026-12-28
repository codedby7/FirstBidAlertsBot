import { searchJobs, type JobStatusFilter } from "../services/matcher";
import { createStorage } from "../services/storage";
import { formatJobsPage } from "../utils/formatter";
import { JOBS_PAGE_SIZE } from "../utils/constants";
import { jobsPageKeyboard } from "./keyboards/main";
import type { InlineKeyboard } from "grammy";

export interface JobsPage {
  text: string;
  replyMarkup: InlineKeyboard;
  total: number;
  page: number;
  totalPages: number;
}

/** Render one page of archived jobs matching `keywords` under `filter`. */
export async function renderJobsPage(
  env: CloudflareBindings,
  token: string,
  keywords: string[],
  filter: JobStatusFilter,
  page: number,
): Promise<JobsPage> {
  const all = await searchJobs(createStorage(env), keywords, filter);
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / JOBS_PAGE_SIZE));
  const clamped = Math.min(Math.max(page, 0), totalPages - 1);
  const jobs = all.slice(clamped * JOBS_PAGE_SIZE, clamped * JOBS_PAGE_SIZE + JOBS_PAGE_SIZE);
  return {
    text: formatJobsPage({ jobs, page: clamped, totalPages, total, filter, keywords }),
    replyMarkup: jobsPageKeyboard(clamped, totalPages, token, filter),
    total,
    page: clamped,
    totalPages,
  };
}
