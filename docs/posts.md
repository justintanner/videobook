# Posts and results

Post a finished image or video in one step: type `/post @a1` (optionally
followed by a caption), or choose **Post…** from the clip's menu. The sheet
offers three destinations:

- **iCloud · iPhone** saves the clip and `caption.txt` to iCloud Drive ›
  Videobook, so they appear in Files on your phones.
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

Over MCP the whole flow is one `post` call with `to` set to `icloud`,
`download`, `x` or `draft`; `download` returns links served with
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
