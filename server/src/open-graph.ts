import { Parser } from "htmlparser2";

export interface OpenGraphImage {
  url: string;
  width?: string | null;
  height?: string | null;
  type?: string | null;
}

export interface OpenGraphData {
  ogTitle?: string;
  ogType?: string;
  ogUrl?: string;
  ogDescription?: string;
  ogSiteName?: string;
  ogLocale?: string;
  ogImage?: OpenGraphImage | OpenGraphImage[] | string | string[];
  ogVideo?: string;
  twitterCard?: string;
  twitterSite?: string;
  twitterCreator?: string;
  twitterTitle?: string;
  twitterDescription?: string;
  twitterImage?: string;
  favicon?: string;
}

type ScalarField = Exclude<keyof OpenGraphData, "ogImage">;
type TextFallbackKey = "title" | "postTitle" | "entryTitle" | "h1Title" | "idDescription";

interface ParsedImage {
  url: string;
  width?: string;
  height?: string;
  type?: string;
}

interface ActiveCapture {
  key: TextFallbackKey;
  depth: number;
  chunks: string[];
}

interface ParseState {
  result: OpenGraphData;
  ogImages: ParsedImage[];
  currentImage: ParsedImage | null;
  ogImageSecureUrls: string[];
  ogImageUrls: string[];
  ogImageWidths: string[];
  ogImageHeights: string[];
  ogImageTypes: string[];
  metaTitle?: string;
  metaDescription?: string;
  itempropDescription?: string;
  inLanguage?: string;
  htmlLang?: string;
  canonicalUrl?: string;
  favicon?: string;
  textFallbacks: Partial<Record<TextFallbackKey, string>>;
}

const SCALAR_META_FIELDS: Readonly<Record<string, ScalarField>> = {
  "og:title": "ogTitle",
  "og:type": "ogType",
  "og:url": "ogUrl",
  "og:description": "ogDescription",
  "og:site_name": "ogSiteName",
  "og:locale": "ogLocale",
  "og:video": "ogVideo",
  "og:video:url": "ogVideo",
  "twitter:card": "twitterCard",
  "twitter:site": "twitterSite",
  "twitter:creator": "twitterCreator",
  "twitter:title": "twitterTitle",
  "twitter:description": "twitterDescription",
  "twitter:image": "twitterImage",
  "twitter:image:src": "twitterImage",
};

function trimmed(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function hasClassToken(classAttr: string | undefined, target: string): boolean {
  if (!classAttr) return false;
  return classAttr.split(/\s+/u).includes(target);
}

function parseDimension(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function handleMeta(attribs: Record<string, string>, inHead: boolean, state: ParseState): void {
  const content = trimmed(attribs.content ?? attribs.value);
  if (!content) return;

  const propertyKey = trimmed(attribs.property ?? attribs.name ?? attribs.itemprop)?.toLowerCase();
  if (propertyKey === "og:image") {
    const entry: ParsedImage = { url: content };
    state.ogImages.push(entry);
    state.currentImage = entry;
    return;
  }
  if (propertyKey === "og:image:secure_url") {
    state.ogImageSecureUrls.push(content);
    return;
  }
  if (propertyKey === "og:image:url") {
    state.ogImageUrls.push(content);
    return;
  }
  if (propertyKey === "og:image:width") {
    state.ogImageWidths.push(content);
    if (state.currentImage && !state.currentImage.width) state.currentImage.width = content;
    return;
  }
  if (propertyKey === "og:image:height") {
    state.ogImageHeights.push(content);
    if (state.currentImage && !state.currentImage.height) state.currentImage.height = content;
    return;
  }
  if (propertyKey === "og:image:type") {
    state.ogImageTypes.push(content);
    if (state.currentImage && !state.currentImage.type) state.currentImage.type = content;
    return;
  }

  const scalarField = propertyKey ? SCALAR_META_FIELDS[propertyKey] : undefined;
  if (scalarField && !state.result[scalarField]) {
    state.result[scalarField] = content;
    return;
  }

  if (!inHead) return;
  const nameKey = trimmed(attribs.name)?.toLowerCase();
  if (nameKey === "title" && !state.metaTitle) state.metaTitle = content;
  if (nameKey === "description" && !state.metaDescription) state.metaDescription = content;

  const itempropKey = trimmed(attribs.itemprop)?.toLowerCase();
  if (itempropKey === "description" && !state.itempropDescription) state.itempropDescription = content;
  if (itempropKey === "inlanguage" && !state.inLanguage) state.inLanguage = content;
}

function handleLink(attribs: Record<string, string>, state: ParseState): void {
  const href = trimmed(attribs.href);
  if (!href) return;
  const relTokens = (attribs.rel ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  if (relTokens.includes("canonical") && !state.canonicalUrl) state.canonicalUrl = href;
  if ((relTokens.includes("icon") || relTokens.includes("apple-touch-icon")) && !state.favicon) {
    state.favicon = href;
  }
}

function zipImages(urls: readonly string[], state: ParseState): ParsedImage[] {
  return urls.map((url, index) => ({
    url,
    ...(state.ogImageWidths[index] ? { width: state.ogImageWidths[index] } : {}),
    ...(state.ogImageHeights[index] ? { height: state.ogImageHeights[index] } : {}),
    ...(state.ogImageTypes[index] ? { type: state.ogImageTypes[index] } : {}),
  }));
}

function selectBestImage(state: ParseState): OpenGraphImage | undefined {
  let candidates: ParsedImage[];
  if (state.ogImages.length > 0) {
    candidates = state.ogImages;
    if (candidates.length === 1) {
      const only = candidates[0];
      if (!only.width && state.ogImageWidths[0]) only.width = state.ogImageWidths[0];
      if (!only.height && state.ogImageHeights[0]) only.height = state.ogImageHeights[0];
      if (!only.type && state.ogImageTypes[0]) only.type = state.ogImageTypes[0];
    }
  } else if (state.ogImageSecureUrls.length > 0) {
    candidates = zipImages(state.ogImageSecureUrls, state);
  } else if (state.ogImageUrls.length > 0) {
    candidates = zipImages(state.ogImageUrls, state);
  } else if (state.result.twitterImage) {
    candidates = [{ url: state.result.twitterImage }];
  } else {
    return undefined;
  }

  let best = candidates[0];
  let bestScore = Math.max(parseDimension(best.width), parseDimension(best.height));
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];
    const score = Math.max(parseDimension(candidate.width), parseDimension(candidate.height));
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }

  return {
    url: best.url,
    ...(best.width ? { width: best.width } : {}),
    ...(best.height ? { height: best.height } : {}),
    ...(best.type ? { type: best.type } : {}),
  };
}

export function extractOpenGraph(input: string | Buffer): OpenGraphData {
  const html = typeof input === "string" ? input : input.toString("utf8");
  const state: ParseState = {
    result: {},
    ogImages: [],
    currentImage: null,
    ogImageSecureUrls: [],
    ogImageUrls: [],
    ogImageWidths: [],
    ogImageHeights: [],
    ogImageTypes: [],
    textFallbacks: {},
  };

  let depth = 0;
  let headDepth = 0;
  let ignoredTextDepth = 0;
  const captures: ActiveCapture[] = [];

  const maybeCapture = (key: TextFallbackKey, currentDepth: number) => {
    if (state.textFallbacks[key]) return;
    if (captures.some((capture) => capture.key === key)) return;
    captures.push({ key, depth: currentDepth, chunks: [] });
  };

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        depth += 1;
        if (name === "head") headDepth += 1;
        if (name === "script" || name === "style") {
          ignoredTextDepth += 1;
          return;
        }
        if (name === "html" && !state.htmlLang) {
          state.htmlLang = trimmed(attribs.lang);
          return;
        }
        if (name === "meta") {
          handleMeta(attribs, headDepth > 0, state);
          return;
        }
        if (name === "link") {
          handleLink(attribs, state);
          return;
        }
        if (name === "title") maybeCapture("title", depth);
        if (hasClassToken(attribs.class, "post-title")) maybeCapture("postTitle", depth);
        if (hasClassToken(attribs.class, "entry-title")) maybeCapture("entryTitle", depth);
        if (name === "h1" && (attribs.class ?? "").toLowerCase().includes("title")) {
          maybeCapture("h1Title", depth);
        }
        if (attribs.id === "description") maybeCapture("idDescription", depth);
      },
      ontext(text) {
        if (ignoredTextDepth > 0 || captures.length === 0) return;
        for (const capture of captures) capture.chunks.push(text);
      },
      onclosetag(name) {
        for (let i = captures.length - 1; i >= 0; i--) {
          const capture = captures[i];
          if (capture.depth !== depth) continue;
          captures.splice(i, 1);
          const value = trimmed(capture.chunks.join(""));
          if (value && !state.textFallbacks[capture.key]) {
            state.textFallbacks[capture.key] = value;
          }
        }
        if (name === "script" || name === "style") {
          ignoredTextDepth = Math.max(0, ignoredTextDepth - 1);
        }
        if (name === "head") {
          headDepth = Math.max(0, headDepth - 1);
        }
        depth = Math.max(0, depth - 1);
      },
    },
    { decodeEntities: true },
  );

  parser.write(html);
  parser.end();

  const { result, textFallbacks } = state;
  const bestImage = selectBestImage(state);
  if (bestImage) result.ogImage = bestImage;
  if (!result.ogTitle) {
    result.ogTitle =
      result.twitterTitle
      ?? textFallbacks.title
      ?? state.metaTitle
      ?? textFallbacks.postTitle
      ?? textFallbacks.entryTitle
      ?? textFallbacks.h1Title;
  }
  if (!result.ogDescription) {
    result.ogDescription =
      result.twitterDescription
      ?? state.metaDescription
      ?? state.itempropDescription
      ?? textFallbacks.idDescription;
  }
  if (!result.ogUrl && state.canonicalUrl) result.ogUrl = state.canonicalUrl;
  if (!result.ogLocale) result.ogLocale = state.htmlLang ?? state.inLanguage;
  if (!result.favicon && state.favicon) result.favicon = state.favicon;

  for (const key of Object.keys(result) as Array<keyof OpenGraphData>) {
    if (result[key] === undefined) delete result[key];
  }

  return result;
}
