# Posts and results

Post a finished image or video in one step: type `/post @a1` (optionally
followed by a caption), or choose **Post…** from the clip's menu. The sheet
offers three destinations:

- **iCloud · iPhone** saves the clip and its caption straight into iCloud
  Drive › Videobook, so they appear in Files on your phones. There are no
  subfolders: each save is named by the date and time it was saved, then the
  book, such as `2026-12-21 14.32 komodo-dance.mp4` with
  `2026-12-21 14.32 komodo-dance.txt` beside it, so the newest clip sorts last
  by name. The time is the browser's local time. Saving again keeps the same
  files while they are still there, and writes them again if they were
  deleted. A name already in use gets a number (`… komodo-dance 2.mp4`)
  instead of replacing that file.
- **Download** downloads the clip to this computer, with links to the clip and
  `caption.txt`, for a manual upload.
- **X** opens the X review to publish now or on a schedule, with optional
  thread replies.

Each Post represents one publication on X, Instagram, TikTok, YouTube or another
platform. It preserves the source clip version and upstream idea/prompt lineage
even when the original cells move or change. The first delivery freezes the
clip and caption, so post the clip again for a different caption or a repost.
After posting by hand, paste the actual post URL and publication time into the
Post. **Add cell → Post** makes an empty Post to fill in later.

Saving to iPhone is the only thing that puts anything in iCloud Drive ›
Videobook. On a Mac the folder is iCloud Drive itself. A server without iCloud
Drive writes the files to its outbox (`VIDEOBOOK_ICLOUD_DIR`), and a sync relay
moves each one to iCloud once and then removes it from the outbox, so a file
you delete on the phone stays deleted. The relay marks itself with
`.videobook-icloud-uploaded` beside the outbox and reports a failure in
`.videobook-icloud-error`. A save counts as uploaded once its files have left
the outbox.

Over MCP the whole flow is one `post` call with `to` set to `icloud`,
`download`, `x` or `draft`; `icloud` takes an optional `time_zone` for the
date and time in the file names (the server's by default), and `download` returns links served with
`Content-Disposition: attachment`. `list_posts` with `status: "scheduled"` lists
the X posts waiting to publish, and `update_post` with `cancel_schedule: true`
cancels one and returns the Post to a draft.

The **Posts** table compares publications within a book, including observations
at similar ages. X metrics are collected after publication/linking, then at 1h,
24h, 72h, 7d and 28d; **Refresh now** adds a current observation. Other platforms
accept manual observations. Missed checks record their actual observation time.
Missing values remain unknown, and X media views are labeled separately because
they may include multiple posts using the same media. Private X metrics depend
on ownership/access and expire after 30 days.

Publication receipts and metric history survive notebook undo. If an X request
has an uncertain outcome, check X and attach the existing post link. Create a
new Post only after verifying that nothing was published. Legacy X tiles migrate in place, with historical media versions marked
unknown when they cannot be established.
