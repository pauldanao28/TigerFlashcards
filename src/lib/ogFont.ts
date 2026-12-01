// Reuse subsetted fonts between share requests; external font downloads should
// never keep the share-image spinner running indefinitely.
type OgFont = { name: string; data: ArrayBuffer; weight: 500 | 900; style: "normal" };
const fontCache = new Map<string, Promise<OgFont[]>>();
const MAX_FONT_CACHE_ENTRIES = 24;
const FONT_FETCH_TIMEOUT_MS = 3500;

async function fetchFont(weight: 500 | 900, text: string): Promise<OgFont | null> {
  try {
    const cssResponse = await fetch(
      `https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@${weight}&text=${encodeURIComponent(text)}`,
      { signal: AbortSignal.timeout(FONT_FETCH_TIMEOUT_MS) },
    );
    if (!cssResponse.ok) return null;
    const css = await cssResponse.text();
    const url = css.match(/src: url\\((.+?)\\) format/)?.[1];
    if (!url) return null;
    const fontResponse = await fetch(url, { signal: AbortSignal.timeout(FONT_FETCH_TIMEOUT_MS) });
    if (!fontResponse.ok) return null;
    return { name: "Noto Sans JP", data: await fontResponse.arrayBuffer(), weight, style: "normal" };
  } catch {
    return null;
  }
}

export function loadOgFonts(text: string): Promise<OgFont[]> {
  const cached = fontCache.get(text);
  if (cached) return cached;

  const request = Promise.all([fetchFont(500, text), fetchFont(900, text)])
    .then(fonts => {
      const available = fonts.filter((font): font is OgFont => font !== null);
      // Retry unavailable fonts on the next share instead of caching failures.
      if (available.length !== 2) fontCache.delete(text);
      return available;
    })
    .catch(() => {
      fontCache.delete(text);
      return [] as OgFont[];
    });

  if (fontCache.size >= MAX_FONT_CACHE_ENTRIES) {
    const oldest = fontCache.keys().next().value;
    if (oldest !== undefined) fontCache.delete(oldest);
  }
  fontCache.set(text, request);
  return request;
}
