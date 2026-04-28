import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "public");
const port = Number(process.env.PORT || 4317);
const FULL_ARCHIVE_REQUEST_SPACING_MS = 1100;

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeHandle(handle) {
  return String(handle ?? "")
    .trim()
    .replace(/^@+/, "")
    .replace(/[^A-Za-z0-9_]/g, "");
}

function normalizeAccountInput(input) {
  const raw = String(input ?? "").trim();
  const urlMatch = raw.match(/(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]+)/i);
  return normalizeHandle(urlMatch?.[1] || raw);
}

function normalizeMention(mention) {
  return normalizeAccountInput(mention);
}

function splitList(value) {
  return String(value ?? "")
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function getTweetText(tweet) {
  return tweet.note_tweet?.text || tweet.text || "";
}

function dateToIsoStart(dateText) {
  return `${dateText}T00:00:00Z`;
}

function dateToIsoEnd(dateText) {
  const requestedEnd = new Date(`${dateText}T23:59:59Z`);
  const latestAllowed = new Date(Date.now() - 60000);
  return (requestedEnd > latestAllowed ? latestAllowed : requestedEnd).toISOString();
}

function csvSafeQueryTerm(term) {
  return String(term ?? "")
    .replace(/[()"]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function queryPartsForTerm(term) {
  const safeTerm = csvSafeQueryTerm(term);
  if (!safeTerm) return [];
  const formattedTerm = safeTerm.includes(" ") ? `"${safeTerm}"` : safeTerm;
  const parts = [formattedTerm];
  if (!safeTerm.includes(" ")) {
    parts.push(`"${safeTerm}"`);
  }
  if (/^[A-Za-z0-9_]+$/.test(safeTerm)) {
    parts.push(`#${safeTerm}`);
  }
  return [...new Set(parts)];
}

function buildSearchQuery({ username, queryParts = [], operators = [], excludeRetweets, excludeReplies }) {
  const relevance = queryParts.length ? `(${queryParts.join(" OR ")})` : "";
  return [
    `from:${username}`,
    relevance,
    ...operators,
    excludeRetweets ? "-is:retweet" : "",
    excludeReplies ? "-is:reply" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function buildSearchSpecs({ username, terms, mention, quoteSourceAccounts, excludeRetweets, excludeReplies }) {
  const specs = [];
  const termParts = [...new Set(terms.flatMap(queryPartsForTerm))];
  if (termParts.length) {
    specs.push({
      type: "term",
      query: buildSearchQuery({ username, queryParts: termParts, excludeRetweets, excludeReplies }),
    });
  }

  if (mention) {
    const mentionParts = [...new Set([`@${mention}`, ...queryPartsForTerm(mention)])];
    specs.push({
      type: "mention",
      query: buildSearchQuery({ username, queryParts: mentionParts, excludeRetweets, excludeReplies }),
    });
  }

  if (quoteSourceAccounts.length) {
    specs.push({
      type: "quote",
      query: buildSearchQuery({ username, operators: ["is:quote"], excludeRetweets, excludeReplies }),
    });
  }

  return specs;
}

function buildSearchUrl({ endpoint, query, startDate, endDate, paginationToken }) {
  const url = new URL(`https://api.x.com/2/tweets/search/${endpoint}`);
  url.searchParams.set("query", query);
  url.searchParams.set("max_results", "100");
  url.searchParams.set("sort_order", "recency");
  url.searchParams.set("tweet.fields", "created_at,text,author_id,public_metrics,entities,note_tweet,referenced_tweets");
  url.searchParams.set("expansions", "referenced_tweets.id,referenced_tweets.id.author_id");
  url.searchParams.set("user.fields", "username");
  url.searchParams.set("start_time", dateToIsoStart(startDate));
  url.searchParams.set("end_time", dateToIsoEnd(endDate));
  if (paginationToken) url.searchParams.set("pagination_token", paginationToken);
  return url;
}

function buildUsersLookupUrl(usernames) {
  const url = new URL("https://api.x.com/2/users/by");
  url.searchParams.set("usernames", usernames.join(","));
  url.searchParams.set("user.fields", "username,protected");
  return url;
}

function buildUserTimelineUrl({ userId, startDate, endDate, paginationToken, excludeRetweets, excludeReplies }) {
  const url = new URL(`https://api.x.com/2/users/${userId}/tweets`);
  url.searchParams.set("max_results", "100");
  url.searchParams.set("tweet.fields", "created_at,text,author_id,public_metrics,entities,note_tweet,referenced_tweets");
  url.searchParams.set("expansions", "referenced_tweets.id,referenced_tweets.id.author_id");
  url.searchParams.set("user.fields", "username");
  url.searchParams.set("start_time", dateToIsoStart(startDate));
  url.searchParams.set("end_time", dateToIsoEnd(endDate));
  const excludes = [];
  if (excludeReplies) excludes.push("replies");
  if (excludeRetweets) excludes.push("retweets");
  if (excludes.length) url.searchParams.set("exclude", excludes.join(","));
  if (paginationToken) url.searchParams.set("pagination_token", paginationToken);
  return url;
}

function getMatchReasons(tweet, terms, mention) {
  const text = getTweetText(tweet);
  const lowerText = text.toLocaleLowerCase();
  const reasons = [];
  for (const term of terms) {
    const normalizedTerm = String(term).trim();
    if (normalizedTerm && lowerText.includes(normalizedTerm.toLocaleLowerCase())) {
      reasons.push(`contains "${term}"`);
    }
  }

  const mentions = tweet.entities?.mentions ?? [];
  if (mention && mentions.some((item) => item.username?.toLowerCase() === mention.toLowerCase())) {
    reasons.push(`mentions @${mention}`);
  }
  if (mention && lowerText.includes(mention.toLocaleLowerCase())) {
    reasons.push(`contains "${mention}"`);
  }

  return [...new Set(reasons)];
}

function buildIncludesIndex(payload) {
  return {
    tweetsById: new Map((payload.includes?.tweets ?? []).map((tweet) => [tweet.id, tweet])),
    usersById: new Map((payload.includes?.users ?? []).map((user) => [user.id, user])),
  };
}

function getQuotedSource(tweet, includesIndex, quoteSourceSet) {
  for (const ref of tweet.referenced_tweets ?? []) {
    if (ref.type !== "quoted") continue;

    const quotedTweet = includesIndex.tweetsById.get(ref.id);
    const quotedAuthor = quotedTweet ? includesIndex.usersById.get(quotedTweet.author_id) : null;
    const username = quotedAuthor?.username;
    if (username && quoteSourceSet.has(username.toLowerCase())) {
      return {
        username,
        tweetId: ref.id,
        url: `https://x.com/${username}/status/${ref.id}`,
      };
    }
  }

  for (const urlEntity of tweet.entities?.urls ?? []) {
    const expandedUrl = urlEntity.expanded_url || urlEntity.unwound_url || urlEntity.url || "";
    const match = expandedUrl.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\/(\d+)/i);
    if (!match) continue;

    const username = normalizeAccountInput(match[1]);
    if (quoteSourceSet.has(username.toLowerCase())) {
      return {
        username,
        tweetId: match[2],
        url: `https://x.com/${username}/status/${match[2]}`,
      };
    }
  }

  return null;
}

function mapTweetResult({ tweet, username, terms, mention, includesIndex, quoteSourceSet }) {
  const quotedSource = getQuotedSource(tweet, includesIndex, quoteSourceSet);
  const reasons = getMatchReasons(tweet, terms, mention);
  if (quotedSource) reasons.push(`quotes @${quotedSource.username}`);
  if (!reasons.length) return null;

  const metrics = tweet.public_metrics ?? {};
  return {
    id: tweet.id,
    username: `@${username}`,
    createdAt: tweet.created_at || "",
    url: `https://x.com/${username}/status/${tweet.id}`,
    text: getTweetText(tweet),
    views: metrics.impression_count ?? null,
    reposts: metrics.retweet_count ?? 0,
    bookmarks: metrics.bookmark_count ?? null,
    likes: metrics.like_count ?? 0,
    replies: metrics.reply_count ?? 0,
    quotes: metrics.quote_count ?? 0,
    quoteSource: quotedSource ? `@${quotedSource.username}` : "",
    quotedPostUrl: quotedSource?.url || "",
    matchedReason: [...new Set(reasons)].join(", "),
  };
}

function mapXError(status, payload) {
  const title = payload?.title || payload?.errors?.[0]?.title || "X API error";
  const detail = payload?.detail || payload?.errors?.[0]?.detail || payload?.errors?.[0]?.message || "";

  if (status === 401 || status === 403) {
    return "X rejected the bearer token or this app does not have access to the selected endpoint.";
  }
  if (status === 429) {
    return "X rate limit reached. Wait for the rate-limit window to reset, then retry.";
  }
  if (status === 400 && /start|time|recent|7/i.test(`${title} ${detail}`)) {
    return "The selected date range is not valid for this endpoint. For recent search, use roughly the last 7 days, or switch to full archive if your plan allows it.";
  }
  return [title, detail].filter(Boolean).join(": ");
}

async function fetchXJson(url, token) {
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": "x-stats-collector-local/1.0",
    },
  });

  const body = await response.text();
  let payload = {};
  try {
    payload = body ? JSON.parse(body) : {};
  } catch {
    payload = { raw: body };
  }

  if (!response.ok) {
    const message = mapXError(response.status, payload);
    const error = new Error(message);
    error.status = response.status;
    error.payload = payload;
    error.rateLimit = getRateLimitInfo(response);
    error.rateLimitReset = error.rateLimit.reset;
    throw error;
  }

  payload._rateLimit = getRateLimitInfo(response);
  return payload;
}

function getRateLimitInfo(response) {
  const limit = response.headers.get("x-rate-limit-limit");
  const remaining = response.headers.get("x-rate-limit-remaining");
  const reset = response.headers.get("x-rate-limit-reset");
  const resetNumber = reset === null ? null : Number(reset);
  return {
    limit: limit === null || Number.isNaN(Number(limit)) ? null : Number(limit),
    remaining: remaining === null || Number.isNaN(Number(remaining)) ? null : Number(remaining),
    reset: resetNumber === null || Number.isNaN(resetNumber) ? null : new Date(resetNumber * 1000).toISOString(),
  };
}

function validateSearchRequest(input) {
  const bearerToken = String(input.bearerToken || process.env.X_BEARER_TOKEN || "").trim();
  const usernames = [...new Set(splitList(input.usernames).map(normalizeAccountInput).filter(Boolean))];
  const terms = splitList(input.terms);
  const mention = normalizeMention(input.mention);
  const includeQuoteSources = input.includeQuoteSources === true;
  const quoteSourceInput = includeQuoteSources
    ? Object.hasOwn(input, "quoteSourceAccounts")
      ? input.quoteSourceAccounts
      : ""
    : "";
  const quoteSourceAccounts = [...new Set(splitList(quoteSourceInput).map(normalizeAccountInput).filter(Boolean))];
  const endpoint = input.endpoint === "all" ? "all" : "recent";
  const startDate = String(input.startDate || "").trim();
  const endDate = String(input.endDate || "").trim();
  const excludeRetweets = input.excludeRetweets !== false;
  const excludeReplies = input.excludeReplies !== false;
  const timelineScan = input.timelineScan !== false;
  const requestedMaxPages = Number(input.maxPagesPerQuery || 1);
  const maxPagesPerQuery = Number.isFinite(requestedMaxPages)
    ? Math.min(10, Math.max(1, Math.floor(requestedMaxPages)))
    : 1;

  if (!bearerToken) return { error: "Enter a bearer token or set X_BEARER_TOKEN before starting the server." };
  if (!usernames.length) return { error: "Enter at least one X username." };
  if (!terms.length && !mention && !quoteSourceAccounts.length) {
    return { error: "Enter a search term, mention, or quote-source account to look for." };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return { error: "Enter a valid start and end date." };
  }
  if (new Date(`${endDate}T00:00:00Z`) < new Date(`${startDate}T00:00:00Z`)) {
    return { error: "End date must be on or after start date." };
  }
  if (endpoint === "recent") {
    const earliestRecent = new Date();
    earliestRecent.setUTCDate(earliestRecent.getUTCDate() - 7);
    const start = new Date(`${startDate}T23:59:59Z`);
    if (start < earliestRecent) {
      return {
        error:
          "Recent search only supports roughly the last 7 days. Shorten the date range or switch Search endpoint to Full archive if your X API plan supports it.",
      };
    }
  }

  return {
    bearerToken,
    usernames,
    terms,
    mention,
    quoteSourceAccounts,
    endpoint,
    startDate,
    endDate,
    excludeRetweets,
    excludeReplies,
    timelineScan,
    maxPagesPerQuery,
  };
}

async function handleSearch(req, res) {
  let input;
  try {
    input = JSON.parse(await readBody(req));
  } catch {
    sendJson(res, 400, { error: "Request body must be valid JSON." });
    return;
  }

  const validated = validateSearchRequest(input);
  if (validated.error) {
    sendJson(res, 400, { error: validated.error });
    return;
  }

  const {
    bearerToken,
    usernames,
    terms,
    mention,
    quoteSourceAccounts,
    endpoint,
    startDate,
    endDate,
    excludeRetweets,
    excludeReplies,
    timelineScan,
    maxPagesPerQuery,
  } = validated;
  const quoteSourceSet = new Set(quoteSourceAccounts.map((account) => account.toLowerCase()));
  const seen = new Set();
  const results = [];
  const perUser = [];
  let apiRequests = 0;
  let lastRateLimit = null;
  let lastFullArchiveRequestAt = 0;

  async function fetchSearchPage(url) {
    if (endpoint === "all") {
      const elapsed = Date.now() - lastFullArchiveRequestAt;
      if (lastFullArchiveRequestAt && elapsed < FULL_ARCHIVE_REQUEST_SPACING_MS) {
        await delay(FULL_ARCHIVE_REQUEST_SPACING_MS - elapsed);
      }
      lastFullArchiveRequestAt = Date.now();
    }

    const payload = await fetchXJson(url, bearerToken);
    apiRequests += 1;
    lastRateLimit = payload._rateLimit ?? lastRateLimit;
    return payload;
  }

  try {
    if (timelineScan) {
      const lookupPayload = await fetchSearchPage(buildUsersLookupUrl(usernames));
      const usersByUsername = new Map(
        (lookupPayload.data ?? []).map((user) => [user.username.toLowerCase(), user]),
      );

      for (const username of usernames) {
        const user = usersByUsername.get(username.toLowerCase());
        let scanned = 0;
        let matched = 0;

        if (!user) {
          perUser.push({
            username: `@${username}`,
            mode: "timeline",
            scanned,
            matched,
            maxPagesPerQuery,
            error: "User not found or unavailable",
          });
          continue;
        }

        let paginationToken;
        let pagesFetched = 0;

        do {
          const url = buildUserTimelineUrl({
            userId: user.id,
            startDate,
            endDate,
            paginationToken,
            excludeRetweets,
            excludeReplies,
          });
          const payload = await fetchSearchPage(url);
          pagesFetched += 1;
          const tweets = payload.data ?? [];
          const includesIndex = buildIncludesIndex(payload);
          scanned += tweets.length;

          for (const tweet of tweets) {
            if (seen.has(tweet.id)) continue;
            const result = mapTweetResult({
              tweet,
              username: user.username,
              terms,
              mention,
              includesIndex,
              quoteSourceSet,
            });
            if (!result) continue;
            seen.add(tweet.id);
            matched += 1;
            results.push(result);
          }

          paginationToken = payload.meta?.next_token;
        } while (paginationToken && pagesFetched < maxPagesPerQuery);

        perUser.push({ username: `@${user.username}`, mode: "timeline", scanned, matched, maxPagesPerQuery });
      }
    } else {
      for (const username of usernames) {
        const specs = buildSearchSpecs({
          username,
          terms,
          mention,
          quoteSourceAccounts,
          excludeRetweets,
          excludeReplies,
        });
        let scanned = 0;
        let matched = 0;

        for (const spec of specs) {
          let paginationToken;
          let pagesFetched = 0;

          do {
            const url = buildSearchUrl({ endpoint, query: spec.query, startDate, endDate, paginationToken });
            const payload = await fetchSearchPage(url);
            pagesFetched += 1;
            const tweets = payload.data ?? [];
            const includesIndex = buildIncludesIndex(payload);
            scanned += tweets.length;

            for (const tweet of tweets) {
              if (seen.has(tweet.id)) continue;
              const result = mapTweetResult({
                tweet,
                username,
                terms,
                mention,
                includesIndex,
                quoteSourceSet,
              });
              if (!result) continue;
              seen.add(tweet.id);
              matched += 1;
              results.push(result);
            }

            paginationToken = payload.meta?.next_token;
          } while (paginationToken && pagesFetched < maxPagesPerQuery);
        }

        perUser.push({
          username: `@${username}`,
          mode: "search",
          queries: specs.map((spec) => spec.query),
          scanned,
          matched,
          maxPagesPerQuery,
        });
      }
    }
  } catch (error) {
    sendJson(res, error.status || 502, {
      error: error.message || "X API request failed.",
      rateLimitReset: error.rateLimitReset,
      rateLimit: error.rateLimit,
      apiRequests,
      details: error.payload?.errors ?? undefined,
    });
    return;
  }

  results.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  sendJson(res, 200, {
    results,
    summary: {
      endpoint,
      users: usernames.length,
      total: results.length,
      startDate,
      endDate,
      perUser,
      apiRequests,
      rateLimit: lastRateLimit,
    },
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body too large."));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

async function serveStatic(req, res) {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);
  const pathname = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
  const normalized = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, normalized);

  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, {
      "Content-Type": contentTypes[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/api/search") {
    handleSearch(req, res);
    return;
  }
  if (req.method === "GET" || req.method === "HEAD") {
    serveStatic(req, res);
    return;
  }
  res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Method not allowed");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`X Stats Collector running at http://127.0.0.1:${port}`);
});
