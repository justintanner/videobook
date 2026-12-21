function nameSegment(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "") || "book";
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function icloudFileStem(bookName: string, savedAt: Date, timeZone?: string): string {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const part = Object.fromEntries(format.formatToParts(savedAt).map(({ type, value }) => [type, value]));
  return `${part.year}-${part.month}-${part.day} ${part.hour}.${part.minute} ${nameSegment(bookName)}`;
}

export interface PostDownload {
  clip_url: string;
  caption_url: string;
  filename: string;
  caption: string;
}

function fileExtension(filename: string): string {
  return /\.[^./]+$/u.exec(filename)?.[0] ?? "";
}

function downloadUrl(bookId: string, artifactId: string, filename: string, saveAs: string): string {
  return `/files/${encodeURIComponent(bookId)}/${encodeURIComponent(artifactId)}/${encodeURIComponent(filename)}?download=${encodeURIComponent(saveAs)}`;
}

export function postDownloadLinks(
  book: { bookId: string; name: string },
  post: { id: string; address: string },
  outbound: { artifactId: string; filename: string; caption: string },
): PostDownload {
  const name = `${nameSegment(book.name)}-post-${post.address.replace(/^@/u, "")}-${post.id.slice(-6)}`;
  const filename = `${name}${fileExtension(outbound.filename)}`;
  return {
    clip_url: downloadUrl(book.bookId, outbound.artifactId, outbound.filename, filename),
    caption_url: downloadUrl(book.bookId, outbound.artifactId, "caption.txt", `${name}.txt`),
    filename,
    caption: outbound.caption,
  };
}
