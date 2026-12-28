// RSS/Atom feed config + a dependency-free parser (regex-based, Workers-safe).

export interface JobItem {
  id: string;
  title: string;
  summary: string;
  url: string;
  budget?: string;
  source: string;
  publishedAt?: string;
}

export interface FeedConfig {
  name: string;
  url: string;
}

export const DEFAULT_FEEDS: FeedConfig[] = [
  { name: "We Work Remotely", url: "https://wewrkremotely.com/categories/remote-programming-jobs.rss" },
  { name: "RemoteOK", url: "https://remoteok.com/rss" },
];

/** FEED_URLS env (comma-separated URLs) overrides the defaults. */
export function getFeeds(env: CloudflareBindings): FeedConfig[] {
  const override = (env as { FEED_URLS?: string }).FEED_URLS;
  if (override?.trim()) {
    return override
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean)
      .map((url) => {
        try {
          return { name: new URL(url).hostname, url };
        } catch {
          return { name: url, url };
        }
      });
  }
  return DEFAULT_FEEDS;
}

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
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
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
    items.push({ id, title, summary, url, source, publishedAt });
  }
  return items;
}

export async function fetchFeed(feed: FeedConfig): Promise<JobItem[]> {
  const res = await fetch(feed.url, {
    headers: { "user-agent": "FirstBidAlertsBot/1.0 (Cloudflare Workers)" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseFeed(await res.text(), feed.name);
}
