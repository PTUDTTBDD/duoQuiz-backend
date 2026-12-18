export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

const DEFAULT_TIMEOUT_MS = 4500;
const DEFAULT_MAX_RESULTS = 6;

const VI_STOPWORDS = new Set([
  "trong",
  "thông",
  "tin",
  "về",
  "được",
  "định",
  "nghĩa",
  "tại",
  "đâu",
  "nào",
  "sau",
  "đây",
  "là",
  "của",
  "các",
  "một",
  "những",
  "cho",
  "khi",
  "với",
  "như",
  "thế",
  "câu",
  "hỏi",
  "hãy",
  "chọn",
  "đáp",
  "án",
  "đúng",
  "sai",
  "nhất",
  "phải",
  "không",
  "việc",
  "khai",
  "báo",
  "ở",
  "gì",
  "từ",
  "đến",
  "theo",
  "bằng",
  "và",
  "hoặc",
  "trên",
  "dưới",
  "giữa",
  "có",
  "thể",
  "cần",
  "dùng",
  "để",
  "làm",
]);

function stripHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function createAbortSignal(timeoutMs: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

/**
 * Rút gọn câu hỏi + đáp án + ghi chú thành truy vấn từ khóa học thuật/kỹ thuật ngắn gọn
 * (ưu tiên thuật ngữ tiếng Anh/ASCII kỹ thuật & bỏ stopword tiếng Việt dài dòng).
 */
export function buildSearchQueryFromQuestion(
  questionText: string,
  note?: string | null,
  options?: string[],
): string {
  const cleanText = (raw: string) =>
    raw
      .replace(/\$[^$]*\$/g, " ")
      .replace(/\\[a-zA-Z]+/g, " ")
      .replace(/[^\p{L}\p{N}\s-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();

  const combinedSource = [questionText, note ?? ""].join(" ");
  const cleaned = cleanText(combinedSource);
  const words = cleaned.split(" ").filter(Boolean);

  // Tách thuật ngữ kỹ thuật (tiếng Anh/ASCII viết hoa hoặc chứa số/ký tự kỹ thuật)
  const techTerms: string[] = [];
  const otherTerms: string[] = [];
  const seen = new Set<string>();

  for (const w of words) {
    const lower = w.toLowerCase();
    if (w.length < 2 || VI_STOPWORDS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    const isAscii = /^[a-zA-Z0-9_-]+$/.test(w);
    if (isAscii && w.length >= 2) {
      techTerms.push(w);
    } else {
      otherTerms.push(w);
    }
  }

  // Nếu có thêm thuật ngữ ngắn từ options (VD: "Response Header", "Response Message")
  if (options && options.length > 0 && techTerms.length < 6) {
    for (const opt of options.slice(0, 4)) {
      const optClean = cleanText(opt);
      const optWords = optClean.split(" ").filter((w) => /^[a-zA-Z0-9_-]{3,}$/.test(w));
      for (const ow of optWords.slice(0, 2)) {
        const lower = ow.toLowerCase();
        if (!seen.has(lower) && techTerms.length < 8) {
          seen.add(lower);
          techTerms.push(ow);
        }
      }
    }
  }

  // Ưu tiên ghép thuật ngữ kỹ thuật trước, bổ sung từ khóa nội dung để tổng tối đa ~8 từ sắc nét
  const prioritized =
    techTerms.length >= 3
      ? [...techTerms.slice(0, 6), ...otherTerms.slice(0, 2)]
      : [...techTerms, ...otherTerms].slice(0, 8);

  return prioritized.join(" ").trim() || cleaned.split(" ").slice(0, 8).join(" ");
}

export function extractTechnicalEnglishQuery(
  questionText: string,
  note?: string | null,
  options?: string[],
): string {
  const combined = [questionText, note ?? "", ...(options ?? [])].join(" ");
  // Split on real whitespace/punctuation boundaries so Vietnamese words with diacritics (e.g. "thông") are NEVER split into ASCII fragments
  const rawTokens = combined.split(/[\s,.;:!?()[\]{}"'`/\\]+/).filter(Boolean);
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const t of rawTokens) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{1,}$/.test(t)) continue;
    const lower = t.toLowerCase();
    if (seen.has(lower) || VI_STOPWORDS.has(lower) || lower === "cau" || lower === "trang") {
      continue;
    }
    seen.add(lower);
    unique.push(t);
    if (unique.length >= 8) break;
  }
  return unique.join(" ");
}

export function detectQueryLanguage(text: string): "vi" | "en" {
  const viChars = text.match(
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi,
  );
  return (viChars?.length ?? 0) >= 2 ? "vi" : "en";
}

async function searchWikipedia(
  query: string,
  lang: "vi" | "en",
  limit: number,
  timeoutMs: number,
): Promise<WebSearchResult[]> {
  if (!query.trim()) return [];
  const endpoint = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${limit}&format=json&utf8=1`;
  const signal = createAbortSignal(timeoutMs);
  try {
    const res = await fetch(endpoint, {
      headers: {
        "User-Agent": "DuoQuizFactVerifier/1.0 (https://duoquiz.app)",
        Accept: "application/json",
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {
        search?: Array<{ title?: string; snippet?: string }>;
      };
    };
    const items = data.query?.search ?? [];
    return items
      .filter((item): item is { title: string; snippet?: string } => Boolean(item.title))
      .map((item) => ({
        title: `${item.title} — Wikipedia (${lang.toUpperCase()})`,
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/\s+/g, "_"))}`,
        snippet: stripHtml(item.snippet ?? "").slice(0, 320),
      }));
  } catch {
    return [];
  }
}

async function searchMdnDocs(
  query: string,
  limit: number,
  timeoutMs: number,
): Promise<WebSearchResult[]> {
  if (!query.trim()) return [];
  const endpoint = `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(query)}&locale=en-US&size=${limit}`;
  const signal = createAbortSignal(timeoutMs);
  try {
    const res = await fetch(endpoint, {
      headers: {
        "User-Agent": "DuoQuizFactVerifier/1.0 (https://duoquiz.app)",
        Accept: "application/json",
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      documents?: Array<{ title?: string; summary?: string; mdn_url?: string }>;
    };
    return (data.documents ?? [])
      .filter((d): d is { title: string; summary?: string; mdn_url: string } =>
        Boolean(d.title && d.mdn_url),
      )
      .slice(0, limit)
      .map((d) => ({
        title: `${d.title} — MDN Web Docs`,
        url: `https://developer.mozilla.org${d.mdn_url}`,
        snippet: stripHtml(d.summary ?? "").slice(0, 320),
      }));
  } catch {
    return [];
  }
}

async function searchStackOverflow(
  query: string,
  limit: number,
  timeoutMs: number,
): Promise<WebSearchResult[]> {
  if (!query.trim()) return [];
  const endpoint = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(query)}&site=stackoverflow&pagesize=${limit}`;
  const signal = createAbortSignal(timeoutMs);
  try {
    const res = await fetch(endpoint, {
      headers: {
        "User-Agent": "DuoQuizFactVerifier/1.0 (https://duoquiz.app)",
        Accept: "application/json",
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: Array<{
        title?: string;
        link?: string;
        is_answered?: boolean;
        score?: number;
        tags?: string[];
      }>;
    };
    return (data.items ?? [])
      .filter((item): item is { title: string; link: string; is_answered?: boolean; score?: number; tags?: string[] } =>
        Boolean(item.title && item.link),
      )
      .slice(0, limit)
      .map((item) => ({
        title: `${stripHtml(item.title)} — Stack Overflow`,
        url: item.link,
        snippet: `Stack Overflow (score ${item.score ?? 0}${item.is_answered ? ", đã có lời giải" : ""}) · Tags: ${(item.tags ?? []).join(", ")}`,
      }));
  } catch {
    return [];
  }
}

async function searchDuckDuckGoInstant(
  query: string,
  limit: number,
  timeoutMs: number,
): Promise<WebSearchResult[]> {
  if (!query.trim()) return [];
  const endpoint = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const signal = createAbortSignal(timeoutMs);
  try {
    const res = await fetch(endpoint, {
      headers: {
        "User-Agent": "DuoQuizFactVerifier/1.0 (https://duoquiz.app)",
        Accept: "application/json",
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      Heading?: string;
      AbstractText?: string;
      AbstractURL?: string;
      RelatedTopics?: Array<{
        Text?: string;
        FirstURL?: string;
        Topics?: Array<{ Text?: string; FirstURL?: string }>;
      }>;
    };

    const results: WebSearchResult[] = [];
    if (data.AbstractText && data.AbstractURL) {
      results.push({
        title: data.Heading || "DuckDuckGo Summary",
        url: data.AbstractURL,
        snippet: stripHtml(data.AbstractText).slice(0, 360),
      });
    }

    for (const topic of data.RelatedTopics ?? []) {
      if (results.length >= limit) break;
      if (topic.Text && topic.FirstURL) {
        results.push({
          title: stripHtml(topic.Text).slice(0, 80),
          url: topic.FirstURL,
          snippet: stripHtml(topic.Text).slice(0, 300),
        });
      } else if (Array.isArray(topic.Topics)) {
        for (const nested of topic.Topics) {
          if (results.length >= limit) break;
          if (nested.Text && nested.FirstURL) {
            results.push({
              title: stripHtml(nested.Text).slice(0, 80),
              url: nested.FirstURL,
              snippet: stripHtml(nested.Text).slice(0, 300),
            });
          }
        }
      }
    }
    return results.slice(0, limit);
  } catch {
    return [];
  }
}

export async function searchWebFallback(
  query: string,
  options?: {
    maxResults?: number;
    language?: "vi" | "en";
    timeoutMs?: number;
    technicalQuery?: string;
  },
): Promise<WebSearchResult[]> {
  const trimmed = query.trim();
  const techQuery = (options?.technicalQuery ?? trimmed).trim();
  if (!trimmed && !techQuery) return [];

  const maxResults = options?.maxResults ?? DEFAULT_MAX_RESULTS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const primaryLang = options?.language ?? detectQueryLanguage(trimmed || techQuery);
  const secondaryLang: "vi" | "en" = primaryLang === "vi" ? "en" : "vi";

  const [mdn, wikiPrimary, stackOverflow, wikiSecondary, ddg] = await Promise.all([
    techQuery.length >= 4 ? searchMdnDocs(techQuery, 3, timeoutMs) : Promise.resolve([]),
    searchWikipedia(trimmed || techQuery, primaryLang, 3, timeoutMs),
    techQuery.length >= 4 ? searchStackOverflow(techQuery, 2, timeoutMs) : Promise.resolve([]),
    searchWikipedia(techQuery || trimmed, secondaryLang, 2, timeoutMs),
    searchDuckDuckGoInstant(techQuery || trimmed, 2, timeoutMs),
  ]);

  const seenUrls = new Set<string>();
  const merged: WebSearchResult[] = [];
  for (const item of [...mdn, ...wikiPrimary, ...stackOverflow, ...wikiSecondary, ...ddg]) {
    const normalizedUrl = item.url.trim();
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) continue;
    seenUrls.add(normalizedUrl);
    merged.push(item);
    if (merged.length >= maxResults) break;
  }

  return merged;
}
