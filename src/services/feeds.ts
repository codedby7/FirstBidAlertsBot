// Feed config + dependency-free parsers (RSS/Atom + JSON APIs), Workers-safe.

export interface JobItem {
  id: string;
  title: string;
  summary: string;
  url: string;
  budget?: string;
  source: string;
  /** Listed/posted date as provided by the feed (ISO string or epoch-as-string). */
  publishedAt?: string;
  /** Application deadline/expiry if the feed provides one — drives running/finished status. */
  expiresAt?: string;
  company?: string;
  location?: string;
  /** Structured tags/skills/categories from the source, when available. */
  tags?: string[];
  category?: string;
  /** Epoch ms of the last poll that included this job (retention input). */
  lastSeenAt?: number;
}

export type FeedFormat =
  | "rss"
  | "remoteok"
  | "remotive"
  | "jobicy"
  | "workingnomads"
  | "himalayas"
  | "hn";

export interface FeedConfig {
  name: string;
  url: string;
  format?: FeedFormat;
  /** Minutes between polls for this feed (cron fires every 5m; feeds are
   *  skipped until their interval elapses). Default DEFAULT_FEED_INTERVAL_MINUTES. */
  intervalMinutes?: number;
}

export const DEFAULT_FEED_INTERVAL_MINUTES = 5;

export const DEFAULT_FEEDS: FeedConfig[] = [
  // Direct freelance & gig boards
  { name: "Freelancer.com", url: "https://www.freelancer.com/rss.xml", format: "rss", intervalMinutes: 5 },
  { name: "Authentic Jobs", url: "https://authenticjobs.com/feed/", format: "rss", intervalMinutes: 60 },
  { name: "ProBlogger", url: "https://problogger.com/jobs/feed/", format: "rss", intervalMinutes: 60 },
  // Remote dev / automation / tech boards
  { name: "We Work Remotely", url: "https://weworkremotely.com/remote-jobs.rss", format: "rss", intervalMinutes: 5 },
  { name: "We Work Remotely · Programming", url: "https://weworkremotely.com/categories/remote-programming-jobs.rss", format: "rss", intervalMinutes: 5 },
  { name: "We Work Remotely · Design", url: "https://weworkremotely.com/categories/remote-design-jobs.rss", format: "rss", intervalMinutes: 15 },
  { name: "We Work Remotely · DevOps", url: "https://weworkremotely.com/categories/remote-devops-sysadmin-jobs.rss", format: "rss", intervalMinutes: 15 },
  { name: "Remote OK", url: "https://remoteok.com/api", format: "remoteok", intervalMinutes: 5 },
  { name: "Remotive", url: "https://remotive.com/api/remote-jobs", format: "remotive", intervalMinutes: 15 },
  { name: "Jobicy", url: "https://jobicy.com/api/v2/remote-jobs", format: "jobicy", intervalMinutes: 15 },
  { name: "Working Nomads", url: "https://www.workingnomads.com/api/exposed_jobs/", format: "workingnomads", intervalMinutes: 15 },
  // Startup & community hiring
  {
    name: "Hacker News · Who is hiring",
    url: "https://hn.algolia.com/api/v1/search_by_date?tags=comment,ask_hn&query=freelance",
    format: "hn",
    intervalMinutes: 60,
  },
  { name: "Himalayas", url: "https://himalayas.app/jobs/api", format: "himalayas", intervalMinutes: 30 },
];

/** Infer the parser from the URL (used for FEED_URLS overrides). */
export function formatForUrl(url: string): FeedFormat {
  const u = url.toLowerCase();
  if (u.includes("remoteok.com/api")) return "remoteok";
  if (u.includes("remotive.com/api")) return "remotive";
  if (u.includes("jobicy.com/api")) return "jobicy";
  if (u.includes("workingnomads.com/api")) return "workingnomads";
  if (u.includes("himalayas.app/jobs/api")) return "himalayas";
  if (u.includes("hn.algolia.com")) return "hn";
  return "rss";
}

/** FEED_URLS env (comma-separated URLs) overrides the defaults.
 *  FEED_INTERVAL_MINUTES sets the poll interval for overridden feeds (default 5). */
export function getFeeds(env: CloudflareBindings): FeedConfig[] {
  const e = env as { FEED_URLS?: string; FEED_INTERVAL_MINUTES?: string };
  if (e.FEED_URLS?.trim()) {
    const interval = Number.parseInt(e.FEED_INTERVAL_MINUTES ?? "", 10) || DEFAULT_FEED_INTERVAL_MINUTES;
    return e.FEED_URLS.split(",")
      .map((u) => u.trim())
      .filter(Boolean)
      .map((url) => {
        let name = url;
        try {
          name = new URL(url).hostname;
        } catch {
          // keep raw string as name
        }
        return { name, url, format: formatForUrl(url), intervalMinutes: interval };
      });
  }
  return DEFAULT_FEEDS;
}

// ── RSS/Atom parsing ────────────────────────────────────────────────────────

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function stripTags(html: string): string {
  // Unwrap CDATA first — otherwise `<![CDATA[...]]>` looks like a tag and is removed.
  const noCdata = html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return decodeEntities(noCdata.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function tag(block: string, names: string[]): string {
  for (const name of names) {
    const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
    if (m) return m[1].trim();
  }
  return "";
}

/** Atom link: prefer rel="alternate" (or no rel), else the first href. */
function atomLink(block: string): string {
  const links = [...block.matchAll(/<link\b([^>]*)>/gi)].map((m) => m[1]);
  const href = (attrs: string) => attrs.match(/href="([^"]+)"/i)?.[1] ?? "";
  for (const attrs of links) {
    if (href(attrs) && !/rel="(self|hub)"/i.test(attrs)) return decodeEntities(href(attrs).trim());
  }
  return links.length ? decodeEntities(href(links[0]).trim()) : "";
}

export function parseFeed(xml: string, source: string): JobItem[] {
  const items: JobItem[] = [];
  const blocks = [
    ...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi),
    ...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi),
  ];
  for (const match of blocks) {
    const block = match[1];
    const title = stripTags(tag(block, ["title"]));
    const url = decodeEntities(tag(block, ["link"]).trim()) || atomLink(block);
    if (!title || !url) continue;
    const summary = stripTags(
      tag(block, ["summary"]) || tag(block, ["description"]) || tag(block, ["content", "content:encoded"]),
    );
    const id = stripTags(tag(block, ["guid", "id"])) || url;
    const publishedAt = tag(block, ["pubDate", "published", "updated", "dc:date"]) || undefined;
    // Freelancer.com embeds e.g. "(Budget: $250 - $7,500 USD)" in the description.
    const budgetMatch = summary.match(/budget:\s*\$?[\d,]+(?:\s*-\s*\$?[\d,]+)?(?:\s*(?:USD|EUR|GBP))?/i);
    const budget = budgetMatch ? budgetMatch[0].replace(/^budget:\s*/i, "").trim() : undefined;
    const expiresAt = tag(block, ["expiryDate", "validThrough", "deadline", "expires"]) || undefined;
    const company = stripTags(tag(block, ["dc:creator", "author"])) || undefined;
    const categories = [...block.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/gi)]
      .map((m) => stripTags(m[1]))
      .filter(Boolean);
    items.push({
      id, title, summary, url, budget, source, publishedAt, expiresAt, company,
      tags: categories.length ? categories : undefined,
      category: categories[0],
    });
  }
  return items;
}

// ── JSON API parsing ────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());

/** Coerce an API field to a string list: arrays as-is, comma-strings split. */
function stringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(str).filter(Boolean);
  if (typeof v === "string" && v.trim()) return v.split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}

/** Epoch seconds/ms or numeric string → ISO; already-ISO strings pass through. */
function epochToIso(v: unknown): string | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const n = typeof v === "number" ? v : /^\d+(\.\d+)?$/.test(str(v)) ? Number(v) : NaN;
  if (!Number.isFinite(n)) return str(v) || undefined;
  const ms = n < 1e12 ? n * 1000 : n; // seconds vs milliseconds
  return new Date(ms).toISOString();
}

function salaryRange(min: unknown, max: unknown, currency = "", period = ""): string | undefined {
  const lo = str(min);
  const hi = str(max);
  if (!lo && !hi) return undefined;
  const cur = currency ? ` ${currency}` : "";
  const per = period ? `/${period}` : "";
  if (lo && hi && lo !== hi) return `${lo}–${hi}${cur}${per}`;
  return `${lo || hi}${cur}${per}`;
}

/** Map raw API records to JobItems, dropping records without title+url. */
function toJobs(
  records: Rec[],
  source: string,
  map: (r: Rec) => Omit<JobItem, "source">,
): JobItem[] {
  const jobs: JobItem[] = [];
  for (const r of records) {
    const j = map(r);
    if (j.title && j.url) jobs.push({ ...j, source });
  }
  return jobs;
}

export function parseRemoteOk(data: unknown, source: string): JobItem[] {
  if (!Array.isArray(data)) return [];
  // First element is a legal-notice object (no id/position) — filtered by toJobs.
  return toJobs(data as Rec[], source, (r) => ({
    id: str(r.id) || str(r.slug) || str(r.url),
    title: str(r.position) || str(r.title),
    summary: str(r.description),
    url: str(r.url),
    budget: salaryRange(r.salary_min, r.salary_max),
    publishedAt: str(r.date) || undefined,
    company: str(r.company) || undefined,
    location: str(r.location) || undefined,
    tags: stringList(r.tags).length ? stringList(r.tags) : undefined,
  }));
}

export function parseRemotive(data: unknown, source: string): JobItem[] {
  const jobs = (data as { jobs?: Rec[] })?.jobs;
  if (!Array.isArray(jobs)) return [];
  return toJobs(jobs, source, (r) => ({
    id: str(r.id) || str(r.url),
    title: str(r.title),
    summary: str(r.description),
    url: str(r.url),
    budget: str(r.salary) || undefined,
    publishedAt: str(r.publication_date) || undefined,
    company: str(r.company_name) || undefined,
    location: str(r.candidate_required_location) || undefined,
    category: str(r.category) || undefined,
    tags: stringList(r.tags).length ? stringList(r.tags) : undefined,
  }));
}

export function parseJobicy(data: unknown, source: string): JobItem[] {
  const jobs = (data as { jobs?: Rec[] })?.jobs;
  if (!Array.isArray(jobs)) return [];
  return toJobs(jobs, source, (r) => ({
    id: str(r.id) || str(r.url),
    title: str(r.jobTitle) || str(r.title),
    summary: str(r.jobExcerpt) || str(r.jobDescription),
    url: str(r.url),
    budget: salaryRange(r.salaryMin, r.salaryMax, str(r.salaryCurrency), str(r.salaryPeriod)),
    publishedAt: str(r.pubDate) || undefined,
    expiresAt: str(r.expiryDate) || undefined,
    company: str(r.companyName) || undefined,
    location: str(r.jobGeo) || undefined,
    category: stringList(r.jobIndustry).join(", ") || undefined,
  }));
}

export function parseWorkingNomads(data: unknown, source: string): JobItem[] {
  if (!Array.isArray(data)) return [];
  return toJobs(data as Rec[], source, (r) => ({
    id: str(r.id) || str(r.url),
    title: str(r.title),
    summary: str(r.description),
    url: str(r.url),
    publishedAt: str(r.pub_date) || undefined,
    company: str(r.company_name) || undefined,
    location: str(r.location) || undefined,
    category: str(r.category_name) || undefined,
    tags: stringList(r.tags).length ? stringList(r.tags) : undefined,
  }));
}

export function parseHimalayas(data: unknown, source: string): JobItem[] {
  const jobs = (data as { jobs?: Rec[] })?.jobs;
  if (!Array.isArray(jobs)) return [];
  return toJobs(jobs, source, (r) => ({
    id: str(r.id) || str(r.guid) || str(r.applicationLink) || str(r.url),
    title: str(r.title),
    summary: str(r.excerpt) || str(r.description),
    url: str(r.applicationLink) || str(r.url),
    budget: salaryRange(r.minSalary, r.maxSalary, str(r.currency), str(r.salaryPeriod)),
    // Himalayas uses epoch seconds for pubDate/expiryDate.
    publishedAt: epochToIso(r.pubDate),
    expiresAt: epochToIso(r.expiryDate),
    company: str(r.companyName) || undefined,
    category: stringList(r.parentCategories).join(", ") || undefined,
    tags: stringList(r.categories).length ? stringList(r.categories) : undefined,
  }));
}

export function parseHnAlgolia(data: unknown, source: string): JobItem[] {
  const hits = (data as { hits?: Rec[] })?.hits;
  if (!Array.isArray(hits)) return [];
  return toJobs(hits, source, (r) => {
    const objectId = str(r.objectID);
    return {
      id: objectId,
      title: str(r.story_title) || str(r.title) || "Hacker News — freelance mention",
      summary: str(r.comment_text) || str(r.story_text),
      url: str(r.story_url) || str(r.url) || `https://news.ycombinator.com/item?id=${objectId}`,
      publishedAt: str(r.created_at) || undefined,
    };
  });
}

const JSON_PARSERS: Record<Exclude<FeedFormat, "rss">, (data: unknown, source: string) => JobItem[]> = {
  remoteok: parseRemoteOk,
  remotive: parseRemotive,
  jobicy: parseJobicy,
  workingnomads: parseWorkingNomads,
  himalayas: parseHimalayas,
  hn: parseHnAlgolia,
};

export interface FetchFeedResult {
  jobs: JobItem[];
  /** True when the server replied 304 (ETag/Last-Modified unchanged). */
  notModified: boolean;
  etag?: string;
  lastModified?: string;
}

/**
 * Fetch a feed, sending stored validators (If-None-Match / If-Modified-Since)
 * when available. Feeds that send neither (Remote OK, Freelancer.com) simply
 * return fresh validators as undefined and are re-downloaded every poll —
 * the per-feed interval gate in pollFeeds still limits how often that happens.
 */
export async function fetchFeedWithState(
  feed: FeedConfig,
  state?: { etag?: string; lastModified?: string },
): Promise<FetchFeedResult> {
  const format = feed.format ?? formatForUrl(feed.url);
  const headers: Record<string, string> = {
    "user-agent": "FirstBidAlertsBot/1.0 (Cloudflare Workers)",
  };
  if (state?.etag) headers["if-none-match"] = state.etag;
  if (state?.lastModified) headers["if-modified-since"] = state.lastModified;

  const res = await fetch(feed.url, { headers, signal: AbortSignal.timeout(10_000) });
  const etag = res.headers.get("etag") ?? undefined;
  const lastModified = res.headers.get("last-modified") ?? undefined;

  if (res.status === 304) {
    return { jobs: [], notModified: true, etag: etag ?? state?.etag, lastModified: lastModified ?? state?.lastModified };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const jobs =
    format === "rss"
      ? parseFeed(await res.text(), feed.name)
      : JSON_PARSERS[format](await res.json(), feed.name);
  return { jobs, notModified: false, etag, lastModified };
}

export async function fetchFeed(feed: FeedConfig): Promise<JobItem[]> {
  return (await fetchFeedWithState(feed)).jobs;
}
