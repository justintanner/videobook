const FAL_STORAGE_HOST = "rest.fal.ai";
const FREE_HOSTS = new Set(["litterbox.catbox.moe", "uguu.se", "tmpfile.link"]);

export function redirectFalStorage(baseURL: string): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === FAL_STORAGE_HOST || FREE_HOSTS.has(url.hostname)
      ? original(`${baseURL}/${url.hostname}${url.pathname}${url.search}`, init)
      : original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}
