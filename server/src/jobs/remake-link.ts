import type { BookManager } from "../book-manager.js";
import { activeBookEngine } from "../book-context.js";
import { registerJobHandler } from "../queue.js";
import { remakeOneClip } from "../trending/remake.js";
import { linkRemakeAnswer, linkRemakeSource, readLinkRemake, writeLinkRemake } from "../trending/remake-link.js";

type RemakeLinkPayload = {
  type: "remake_link";
  bookId: string;
  remakeSourceId: string;
  notebookId: string;
  retryFailed?: boolean;
};

export function registerRemakeLinkJob(books: BookManager): void {
  registerJobHandler("remake_link", async (payload, context) => {
    const job = payload as unknown as RemakeLinkPayload;
    const engine = activeBookEngine();
    const state = await readLinkRemake(engine, job.remakeSourceId);
    if (!state) throw new Error(`Video ${job.remakeSourceId} has no remake to run`);
    const source = await linkRemakeSource(engine, job.remakeSourceId);
    const record = await remakeOneClip({
      books,
      day: engine,
      bookId: job.bookId,
      notebookId: job.notebookId,
      sourceArtifactId: job.remakeSourceId,
      sourceUrl: state.url ?? source.url,
      handle: source.handle,
      caption: source.caption,
      config: state.config,
      tag: state.tag,
      ...(state.record ? { existing: state.record } : {}),
      retryFailed: job.retryFailed === true,
      save: (next) => writeLinkRemake(engine, job.remakeSourceId, { ...state, record: next }),
      signal: context.signal,
    });
    return linkRemakeAnswer(job.remakeSourceId, { ...state, record });
  });
}
