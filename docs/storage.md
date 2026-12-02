# Storage

Each book owns an isolated `videobook-engine` schema-v28 root under
`VIDEOBOOK_LIBRARY_DIR/<book UUIDv7>/`. That root holds its embedded DoltLite
catalog, content-addressed objects, managed files, notebook graph, primary sequence,
history, and runtime tables. Media bytes can be published to B2 under immutable
keys. Per-book scheduled posts live in ignored engine runtime settings. Only
application-wide credentials, including X OAuth tokens, live separately at
`VIDEOBOOK_APP_STATE_PATH`; that file is never part of a public book record.

Remote media downloads are checked against their expected SHA-256 before entering
the local content store or an artifact workspace. Corrupt downloads return
`OBJECT_UNAVAILABLE` and leave the book intact; correcting the remote content
allows a retry. Existing local objects are not retroactively rehashed.

The global clip archive is an application-level rebuildable cache, not book
semantic state. Its search indexes and topic/person markers are derived from
immutable media, transcript, and ingest objects. When a book asset is archived,
the catalog keeps the canonical archive link and user-visible archive metadata
on that artifact; deleting or rebuilding the external archive cache does not
change the book's revision history.

Rewind is forward-only: Videobook materializes the selected historical state,
then creates a new revision. It never checks out detached history, rewrites
history, or deletes canonical B2 objects.

The engine materializes scratch paths within each book root for ffmpeg and
Remotion. `/files/:bookId/:artifactId/*` resolves managed content through the
selected book engine; file paths are not an authoritative data model.

## Portable book archives

Export a complete editable book, upload the archive yourself, and import it
on another machine running a compatible Videobook release:

```bash
videobook export-book pig --out ~/Downloads/pig.videobook.tar.gz
videobook import-book /path/to/pig.videobook.tar.gz
```

Both commands honor `--library` and `--home`. For this checkout's development
library, use `--library ./runtime/books`. Add `--json` for a machine-readable
result. Export prints the archive size and SHA-256; verify the checksum after
uploading. The commands coordinate with the running local app, or take
exclusive library ownership when it is stopped.

Export requires an idle book. It briefly fences that book for a consistent
snapshot; editing can continue while the CLI compresses the pinned snapshot.
The archive preserves identities, notebook graphs, media versions, history,
job records, and posting records. Canonical media appears once; model caches,
duplicate workspaces, source connection configuration, and application
credentials are excluded.

Import verifies inventory, catalog integrity, and checksums before atomically
adding the book. Existing names/IDs are rejected. Format v1 requires schema 28.
Imported publishing, research, and metrics schedules retain their settings
and history but start paused. Explicitly resume them with:

```bash
videobook run set_book_automation book_id=<imported-book-id> paused=false
```

Resuming schedules does not resume automatic goal spending. A goal approved
for automatic continuation in the source library pauses on import and keeps
its allowance, reservations and usage; approve it again in the new library
with the goal's `auto_continue` action before it can spend.

The source stays intact. Delete it separately after checking the imported book.
Interrupted commands clean their staging; abandoned workspaces are recovered
when their owning process has exited.

## Object storage

The storage-specific variables are:

```text
VIDEOBOOK_LIBRARY_DIR
VIDEOBOOK_APP_STATE_PATH
VIDEOBOOK_OBJECT_PREFIX
VIDEOBOOK_CATALOG_BACKUP_URL_TEMPLATE
B2_ACCESS_KEY_ID
B2_SECRET_ACCESS_KEY
B2_REGION
B2_BUCKET
B2_ENDPOINT
```

With B2 configured, each book stores its media under
`<VIDEOBOOK_OBJECT_PREFIX>/books/<bookId>/`, so forgetting media in one book
never removes another book's backup. Books backed up before this layout keep
reading the shared prefix. Their next `storage_sync` copies every object into
the book's own prefix, from local bytes or the shared copy; when neither exists,
storage status reports `incomplete` with `missingObjects`. Forget deletes a
shared copy only after every other book in the library that holds the same
bytes has its own.
