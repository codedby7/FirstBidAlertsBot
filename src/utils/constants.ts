import { BOT_IDENTITY, HELP_TEXT } from "../bot/identity";

export { HELP_TEXT };
export const SERVICE_NAME = BOT_IDENTITY.name;

export const MAX_KEYWORDS = 10;
export const KEYWORD_MAX_LENGTH = 50;
export const SEEN_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const JOB_ARCHIVE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const SEARCH_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour
export const JOBS_PAGE_SIZE = 5;
