# Research books

`trending_research` manages one TikTok research schedule per country. The control book (`tiktok-th-research` for Thailand) stores the schedule, sighting ledger, source health and run history. Videobook keeps no clock for research: nothing samples, cuts, retries, deletes or remakes until a caller asks, and `op=advance` is the one call to repeat (see [Who runs the schedule](#who-runs-the-schedule)). The pass that reaches the daily cutoff creates a day book such as `tiktok-th-2026-10-28`: its notebook holds a summary at `@a1`, followed by ranked videos in column 1 and caption, metrics, author and source notes in column 2. Rank cells and the summary's download status follow each download through completion, failure and retry: a failed download keeps its rank and latest failure reason, and a successful retry clears it. A retained run whose completed downloads still show an old failure reason, as runs recorded before 0.4.0 can, is brought up to date on the next `op=advance` or `op=settle` without downloading anything again.

A failed download is retried with backoff for up to three attempts on the cut's local date. Set `substitute_failures=true` to replace a clip whose download fails for good with the next runner-up from the same cut. A download fails for good after its third attempt, or at once when the error says the post was removed or is unavailable, as TikTok's "Video not available" does, or that TikTok shows the post only in its home region, and a runner-up is left to replace it. TikTok refuses some posts to every request from outside their home region (status code 10231, which its page data names `cross_border_violation`; the download error reads `geo-blocked: … TikTok shows this post only in its home region`), so research run from another country can lose several picks in a row. The cut therefore stores up to four runners-up per clip (4 × `top_n`) in ranked order, fewer when that would take a rank past 63, so every rank fits the notebook. The substitute joins the day book as the next rank and gets the same three attempts. The summary names each substitute and the clip it replaced, its Why column marks both rows, and the failed row stays visible as failed. When no eligible runner-up is left, the summary says so. Substitution happens only on the cut's local date while the schedule is enabled, and never delivers more than `top_n` clips. It is off by default; a run cut while it was off is never substituted.

When the server sets `VIDEOBOOK_RESEARCH_PROXY` (see [configuration](configuration.md#tiktok-and-url-downloads)), a ranked clip whose download TikTok refuses with status code 10231 gets one more try through that proxy before it counts as failed. The server first asks Cloudflare's trace page over HTTPS, through a tunnel in the proxy to port 443, which country it leaves from (10-second limit) and continues only if that is the schedule's country. The try is the same yt-dlp request plus `--proxy`, at least 5 seconds after the direct try and stopped after 3 minutes. A clip it delivers completes its rank, so no runner-up replaces it. If the check or the try fails, the download fails with the same `geo-blocked` reason and substitution proceeds as without the setting. Within research, only this download uses the proxy: never the cut, clips TikTok did not refuse, other failures or remake candidates. A link you add uses it only after a site's bot check, as [configuration](configuration.md#tiktok-and-url-downloads) describes. Each download in a run record gains `via` (`direct` or `exit`) and, when the proxy was considered, `exit` with `checkedAt`, `ok`, `country`, `tried` and `reason`. `op=status` adds `exit: { configured, address, lastCheck }`, where `address` never shows credentials.

Create the Thailand schedule through the CLI relay. Every argument has a default, so the country can be omitted:

```bash
videobook run trending_research op=schedule
videobook run trending_research op=run
videobook run trending_research op=status
```

Defaults are platform `tiktok`, country `TH`, timezone `Asia/Bangkok`, cutoff `00:30` local time, four samples per day, up to 10 clips per day book, a 24-hour `trending` window, `ranking=authentic`, promoted content excluded, and 30-day retention. The `trending` window uses the time a feed observed a clip. Use `window=posted` to select by posting time. Authentic ranking looks back at least 48 hours in either window. Other countries require an explicit timezone when first scheduled. Updates preserve unspecified settings and the schedule identity. `op` defaults to `run`. `list`, `run`, and `status` use the only existing schedule when there is exactly one, and Thailand otherwise. `schedule` and `unschedule` default to Thailand even when another country exists.

Research spends nothing: it samples free feeds and ranks without any AI check. Authentic ranking skips clips picked on earlier days, including clips an earlier night's remake used, and screens out likely paid reach, promoted and photo posts, posts flagged as AI-generated, posts from other countries, and clips that are too old, too long or have too few views. It ranks the rest on earned engagement: like rate, multiplied by views per day and by share, save and comment rates.

Choose `ranking=views` to order clips by lifetime views or `ranking=consensus` to combine their ranks across sources. To switch an existing schedule, use `op=schedule ranking=authentic` and pass `sources` if you also want to change its feeds. For example, this switches the schedule and accepts clips up to a week old with at least 50,000 views.

```bash
videobook run trending_research op=schedule ranking=authentic criteria='{"maxAgeDays":7,"minViews":50000}'
```

The optional `criteria` object sets the minimum view count (`minViews`, default 100,000), maximum days since posting (`maxAgeDays`, default 30), and maximum clip length (`maxDurationSeconds`, default 60). Updating one criterion preserves the others, and `op=status` shows the effective criteria.

The default source IDs are `endless` (country trending feed) and `tiktok-creative-center` (weekly organic cross-check and fallback). `omkar` is added only when `OMKAR_API_KEY` is set and the `@apicity/omkar` package is installed. Without an Omkar key, `op=status` reports omkar as not configured and authentic ranking draws candidates only from the free Endless feed. A day book may then contain just a few clips. Set `options.categories` on the `omkar` source to choose Explore feeds, for example `{"id":"omkar","options":{"categories":["comedy","animals"]}}`. Each sample requests the country's trending feed first, then the selected categories in order. The default Omkar categories are `daily-life`, `society`, `comedy`, and `animals`. Setting `options.explore` to `true` also requests `all` before the listed categories. Each distinct feed is requested once per sample. Successful feeds contribute clips even when another feed fails, and source health names failed feeds and unknown categories. A clip found in multiple feeds keeps its first occurrence.

The monthly Omkar request budget is samples per day × (1 + number of distinct Explore categories) × 31. The defaults use 4 × (1 + 4) × 31 = 620 of the 1,000 free requests per month. Promoted Omkar videos (`is_ad`) are excluded with the other promoted filters. One source failure does not stop the others. Research downloads never start transcription, translation, analysis or paid tagging.

Retention is queued once per cutoff by `op=advance`, and `op=retention` runs it now. It deletes day books older than `retention_days` (default 30) once their rank list, sources and download outcomes are copied into the control book history, and it never deletes the control book or a book missing from the run records. A day book renamed away from its date slug is kept and reported, and a day book whose remake is still running waits for it. The same run prunes the control book's sighting ledgers older than both `retention_days` and the 8 days a cut reads, so status and dated runs for earlier dates find an empty ledger.

`op=list` lists schedules; `op=status` adds ledger counts, source health, whether omkar is configured, recent failures, the times the timetable next has a sample and a cut due, and retention (the next run, the last run's deletions, pruned ledger dates and errors, and recent deletions). `op=unschedule` switches the schedule off, so `op=advance` skips it, while preserving the books and history; re-enable with `op=schedule enabled=true`. `op=run` samples immediately. Add `date=2026-10-28` to enqueue a cut for that local date and its configured cutoff using the ledger currently available; completed cuts are idempotent. The chat command `/trending schedule` creates the Thailand schedule. `/trending` and `/trending TH` sample, and `/trending TH 2026-10-28` cuts that date. `/trending status` inspects the only schedule, or Thailand when more than one exists. A disabled schedule must be enabled before a manual run.

## Who runs the schedule

A schedule is a timetable, not a timer. Earlier builds polled it every minute inside the server; now the work happens only when something calls the tool, so an agent team, a cron entry or a person at the CLI decides when research runs. Every operation is built in and safe to repeat:

| Operation | What it does |
| --- | --- |
| `op=advance` | For every schedule that is on, queues what the timetable has due since the last pass: missed samples, the day's cut, retention and the post scan once per cut, one retry pass for unsettled downloads, and the remake when it is switched on. Returns the job keys it queued for each schedule. |
| `op=run` | Samples now, or with `date=` cuts that local date. |
| `op=settle` | One retry and substitution pass for a cut's downloads (`date=`, default the latest cut). Returns `settled` and the downloads by status. |
| `op=retention` | Applies the retention rule for `date=` (default today's local date). |
| `op=scan_posts` | Runs the post scan now. |
| `op=remake` | Runs or resumes the remake for a cut. |

To keep the old behaviour, call `advance` every few minutes around the cutoff and a few times a day for the samples; a pass waits up to 20 minutes on a cut, so give it a long timeout:

```bash
videobook run --timeout 1800 trending_research op=advance
```

A pass that comes late catches up: it replays the samples and cuts the timetable had due since the previous pass, without duplicating a job. An agent that wants to steer the night itself uses the single operations instead.

## Nightly remake on Flow2API

The optional remake swaps your character into the night's ranked clips until three videos are finished. It runs on Google Flow credits through Flow2API and has no USD budget. The server needs `FLOW2API_BASE_URL` and `FLOW2API_API_KEY`, and the schedule needs a character image:

```bash
videobook run trending_research op=schedule country=TH 'remake={"enabled":true,"character":{"bookId":"<book id>","artifactId":"<image id>","description":"the man in the green shirt"},"ownHandle":"jtbkk"}'
```

With `KIE_API_KEY` set, a frame or an edit that fails on Flow2API falls back to a paid Kie model: GPT Image 2.6 Sunburst for the frame and MiniMax H3 for the video. `op=status` shows `remake.flow` and `remake.fallback` (whether each is configured, and its two models), whether the character is available, and the last remake.

Once the night's downloads settle, the remake walks the ranked clips in rank order: delivered clips first, then substitution runners-up, then the rest of the cut's ranked pool, downloading clips as it goes. It skips any clip an earlier night's remake used, and takes no more clips once three have a finished video or a video still to make. Free local checks reject a clip when:

- its picture is not near 9:16;
- its caption mentions children, pets, lip sync, cosplay or lyrics;
- it is shorter than 5 seconds.

Every clip that passes gets its own notebook row:

1. The source clip, and a muted trim of its first 15 seconds (all of a shorter clip).
2. The trim's first frame.
3. A Nano Banana 3 cell (2K, 9:16) with the first frame as `@image1` and the character as `@image2`: "exactly same as @image1 but replace the main person with the man in the green shirt @image2 and add monitor lizards in the background of the scene, behind the main person, realistic, matches frame".
4. An Omni 1.2 Flash video edit of the trim, from that frame: "exactly like @video1 but replace the main person with the man in the green shirt from @image1 and keep the monitor lizards from @image1 in the background".

Each finished edit gets the source clip's own sound for the seconds it covers. The first finished edit also gets burned graphics with creator credit and a TikTok draft Post with a locally written Thai caption; review it before posting. The other edits stay in the notebook, ready to finish by hand. The day book summary counts the clips, frames and edits, says how many clips used a Kie fallback, and lists the clips the checks turned down.

Each frame and each edit gets up to four Flow2API attempts. Google refuses some swaps on one try and accepts them on the next (for example "Google refused to edit speech in this clip"), so a refusal or other failure is tried again. With `KIE_API_KEY` set, a step gets two Flow2API attempts and then two on its Kie model. After the last attempt only that clip fails, and a clip whose frame failed skips its edit. A generation that a server restart interrupted counts as one of those attempts.

When Flow2API itself is unavailable (a signed-out Google account, no available token, or a connection error), no attempt is counted and no Kie model is used. The remake waits 30 minutes and continues where it stopped, up to 16 times in a row and never past the next cut. When only videos are unavailable, it first makes the Nano Banana 3 frames for the night's clips and edits them once videos work again. If Flow2API is still unavailable after the sixteenth wait, the remake stops; with `KIE_API_KEY` set it makes the waiting frames and edits on Kie instead.

Run or resume a remake on demand with `op=remake`, which uses the latest cut unless you pass a date. A remake that stopped, for example because Flow2API was not configured, starts again from where it stopped:

```bash
videobook run trending_research op=remake date=2026-12-14
```

## Remake one link

`remake_video` runs the same recipe on one video, in any book, without a schedule or a cut. It uses Flow2API only and never falls back to a paid model:

```bash
videobook run create_book name=one-remake
videobook run remake_video book_id=<book id> url=https://vt.tiktok.com/<code>/
```

It downloads the link into the book, runs the same local checks, cuts the muted trim of the first 15 seconds, makes the Nano Banana 3 frame and the Omni 1.2 Flash edit (up to four attempts each), puts the source's sound back, burns the credit line and saves the TikTok draft Post. The character and your handle come from the research schedule's saved remake setting. Without one, or to use another character, pass an image in the book:

```bash
videobook run upload_file book_id=<book id> filename=character.jpg --base64 data=./character.jpg
videobook run remake_video book_id=<book id> url=<link> character_asset_id=<image id> character_description="the man in the green shirt" own_handle=jtbkk
```

`asset_id=@a1` remakes a video that is already in the book, and `use_chrome_profile=true` downloads a TikTok post that needs a signed-in viewer. The call returns once the source is in the book and the remake is queued; `videobook run` then waits for the job. `op=status` shows each step with its attempts and the finished video and draft. If Flow2API is unavailable the remake stops as `waiting`: run the same command again to go on. `retry_failed=true` starts failed steps again.
