# Changelog

All notable changes to the `videobook` npm package are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Mureka V9.6 Song on WaveSpeed (`wavespeed:mureka-ai/mureka-v9.6/generate-song`, #1 on vocal music): sings the lyrics you write in a style you describe, for $0.225 per song at any length.
- Mureka V9.6 Instrumental on WaveSpeed (`wavespeed:mureka-ai/mureka-v9.6/generate-bgm`, #3 on instrumental music): background music from a prompt for $0.225 per track at any length.
- A length option (120 to 300 seconds) on the three Mureka V9.5 models on WaveSpeed. The price does not change. The two song models refuse a length together with a reference, vocal or melody file id before anything is sent.

### Changed

- Runs on Api City 0.34.7. The text-to-speech and voice-cloning boards refresh to 2026-12-29. Default models do not change.

### Fixed

- OpenAI image edits with two or more pictures (all five `openai:` image models) now send the pictures the way OpenAI accepts them. OpenAI refused such an edit with `duplicate_parameter`.

### Removed

- fal withdrew Luma Ray 3.2, so Videobook no longer offers its text-to-video, image-to-video, video-to-video or reframe models.

### Security

- Updates `videobook-engine` to 6.0.1 (`tar` 8.2.3), fixing eight `tar` advisories; cancelling a book import during the restore no longer stops the server or the command.
- Raises the `ws` dependency to `^8.23.4` and locks `ws` 8.23.4 to address GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525.

## [0.11.9] - 2026-12-29

### Added

- Muse Image 2 on Kie (`kie:muse/image-2-0`, #8 on text-to-image): generates, edits and combines up to 10 images referenced as `@Image1` to `@Image10`, at 1K, 2K or explicit pixel dimensions in WebP, PNG or JPEG for $0.005 per image.
- MAGI-2 reference-to-video on Kie (`kie:magi-2/reference-to-video`, #10 on reference-to-video): 4 to 30 second 1080p clips from up to 10 images, 5 videos and 5 audio clips (at least one reference; reference length is not billed) for $0.088 per second.
- Suno `V6_1` and `V6_1_WILD` model choices on Kie Suno V6 (`kie:ai-music-api/generate`, default stays `V6`, $0.06 per request or $0.12 with Max Mode).
- Suno Speech on Kie (`kie:ai-music-api/speech`, under `speech`): speaks an explicit 1 to 5,000 character script (`customMode: true`) with optional Suno version (`V6_MINI`, `V6`, `V6_WILD`, `V6_1`, `V6_1_WILD`), tone, variety, vocal gender and background music controls for a flat $0.06 per request.
- Seed Audio 1.5 Text to Audio on Kie (`kie:bytedance/seed-audio-1-5-text-to-audio`, under `dialogue`): generates spoken scenes with sound effects and music ($0.00225 per second). Spoken words must be placed inside quotes (shown in plain words in the picker and review before sending), with either up to 6 reference voice clips or 1 scene image, never both.
- Mureka V9.6 song (`fal:mureka/v9.6/generate/song`, #1 on vocal music, $0.15 with lyrics or $0.50 from a prompt alone) and instrumental (`fal:mureka/v9.6/generate/instrumental`, #3 on instrumental music, $0.15) on fal, always sending `num_outputs: 1` by default and refusing counts above 1.
- ACE Music v1 on WaveSpeed (`wavespeed:ace-music/ace-music-v1`, #2 on vocal music): hosted 30 to 360 second vocal or instrumental (when lyrics are omitted) songs in MP3, WAV or FLAC for $0.15 per song.

### Changed

- Runs on Api City 0.34.6. Estimates and rate displays follow the updated MachGen `Kling-v4.5-preview` prices ($0.066/s at 480p and $0.246/s at 1080p, up from $0.049 and $0.197, before the 15% Generation Credit). The image-editing, text-to-speech, vocal music and instrumental music boards refresh to 2026-12-28 (`fal:elevenlabs/music/v2.5` leaves the vocal music top ten). Default models do not change.
- Downloading a Post is now one click from the Post tile header, context menu or inspector, saving the frozen clip alongside direct links to the clip and `caption.txt` for manual upload.

### Removed

- Local ACE-Step cover-song generation is gone: the `make_cover_song` tool, the `/make-cover-song` and `/replicate-song` slash commands, `npm run install:acestep` and the `VIDEOBOOK_ACESTEP_*` settings have been removed.
- iCloud Drive delivery of Posts is gone: **Save to iPhone** (`iCloud · iPhone`), `post to=icloud` (and its `time_zone` argument), `service_status service=icloud` and the `VIDEOBOOK_ICLOUD_DIR` outbox/sync relay have been removed; Posts now deliver via one-click **Download** or **X**.

### Fixed

- Suno V6 on Kie (`kie:ai-music-api/generate`, offered since 0.11.4) now saves its finished song. Kie returns completed tracks in a `data` list with `audio_url` entries rather than `resultUrls`, which Videobook did not read, so a finished, paid song ended with `Provider returned no audio`.

## [0.11.8] - 2026-12-28

### Added

- Kling 4.5 Preview on Kie: text-to-video (`kie:kling-4.5-preview/text-to-video`, #1 on text-to-video), frames-to-video (`kie:kling-4.5-preview/image-to-video`, #1 on frames-to-video, required first frame and optional last frame) and reference-to-video (`kie:kling-4.5-preview/reference-to-video`, #1 on references, 1 to 9 images named `@image_1` to `@image_9` across six fixed aspect ratios without `auto`). All three make 3 to 45 second clips at 480p ($0.059/s, including optional `draft` clips) or 1080p ($0.221/s), and always send explicit resolution (`1080p`) and duration (`12` s) defaults so Kie never falls back to an unpinned 30 second 1080p bill.
- MAGI-2 frames-to-video on Kie (`kie:magi-2/image-to-video`, #7 on frames-to-video), taking a required first frame and optional last frame for 4 to 30 second clips at 1080p ($0.088/s) with optional sound and seed.
- Optional `duration` (120 to 300 seconds, not combined with `instrumental_id`) on fal Mureka Instrumental (`fal:mureka/api/generate/instrumental`), and optional `dynamic_range` (`sdr` or `hdr`, with `hdr` at 4K for $0.59/s) on WaveSpeed HappyWan Prime text-, frames- and reference-to-video.

### Changed

- Runs on Api City 0.34.4. WaveSpeed Eleven v4 and Eleven v4 Turbo return to a 10,000 character text limit (up from 5,000). Kie Muse Video 2 (`kie:muse/video-2-0`) now ranks #2 on text-to-video and reference-to-video in addition to #4 on frames-to-video, and the voice-cloning board refreshes to 2026-12-26. Default models do not change.

### Fixed

- Signing in to X from a hosted Videobook (such as `vb.superlzy.com`, or another authenticated HTTPS site configured with `VIDEOBOOK_X_CALLBACK_ORIGIN`) now returns to Videobook on `/api/x/callback` to finish the connection, while local runs keep using the loopback callback on `127.0.0.1:8765`; duplicate or superseded callbacks no longer cancel the current sign-in.

## [0.11.7] - 2026-12-26

### Added

- Kling 4.5 Preview text-to-video (`fal:kling/v4.5-preview/text-to-video`) and frames-to-video (`fal:kling/v4.5-preview/image-to-video`) on fal, completing the Kling 4.5 Preview family alongside MachGen and fal reference-to-video. Both make 3 to 45 second clips at 480p ($0.066/s) or 1080p ($0.246/s, default 1080p); frames-to-video takes a first frame, a last frame alone (requiring a prompt) or both.
- Muse Image 2 text-to-image on WaveSpeed (`wavespeed:meta/muse-image-2/text-to-image`), across 11 aspect ratios at 1k or 2k (default 2k) in JPEG, PNG or WebP for $0.01 per image.
- Lyria 4 music generation on WaveSpeed (`wavespeed:google/lyria-4/music`), with a 1 to 20,000 character prompt, an optional instrumental reference audio clip (at least 3 seconds) and MP3 or WAV output for $0.125 per generation.

### Changed

- Runs on Api City 0.34.2. Estimates and rate displays follow the updated `@apicity/cost` rates: fal Pixelcut Looping Video halves to $0.04 / $0.08 / $0.16 per second (480p / 768p / 1080p), and Kie Seedance 2.6 Flash drops to $0.11 / $0.066 per second at 720p and $0.226 / $0.136 at 1080p ($2.71 for a 12 s 1080p clip from text). The frontier rankings in the model pickers use the 2026-12-24 image and video boards (2026-12-23 for image editing), where Dreamina Seedance 2.6 enters at #3 on text, edits and references and #2 on frames, Muse Image 2 moves to #8 on text-to-image, and `fal:bytedance/seedance-2.5/us/text-to-video` returns to hidden now that Seedance 2.5 left the text-to-video top ten. Default models do not change.
- Search is plain text search ordered by date. `search_moments` and `search_library_assets` match the words of a query (and text in double quotes exactly) against each asset's label, prompt, description, on-screen text, scene descriptions and transcript, and return the newest assets first; `search_moments` takes `order: "oldest"` to reverse it. Nothing is downloaded and no model runs: the CLIP and CLAP models, ONNX Runtime, USearch and Transformers.js are no longer installed, so an install approves four scripts instead of six (`ffmpeg-static`, `ytdlp-nodejs`, `@dolthub/doltlite`, `esbuild`) and Intel Macs search like every other platform. The first search of an existing book builds its text index in the background (`rebuild_search_index`) and the Assets panel repeats the search when it is done. Runs on `videobook-engine` 6.0.0.
- Model pickers show the models that cannot be used for the request as disabled rows after the usable ones, each with a reason beside its name: the inputs it still needs, why it is not available, or that it is retired. This covers the notebook cell editor, the chat generation review, the Actions sheet and the image editor. A saved model stays selected when its inputs no longer fit, and switching provider selects only a usable model.

### Removed

- Searching by image or video: the **Like an image** and **Like a video** modes and the **Similar** button of the Assets panel, the `reference_id` and `reference_range` arguments of `search_moments` and `search_library_assets`, the `prepare_search_reference`, `repair_library_search_indexes` and `get_search_index_status` tools, the `/api/search-references` routes, `visual` and `audio` search modalities, the `prepare:search-models`, `test:models`, `benchmark:search` and `extract:videocity-benchmark` scripts, and the `VIDEOBOOK_MODEL_CACHE_DIR` and `VIDEOBOOK_MODEL_DOWNLOAD` settings. The model cache in `~/.cache/videobook/models` is no longer read and can be deleted.

### Fixed

- Analysis and chat through Kie's GPT models work again. With **Astra 6.3**, **Astra** or **Sol 5.6** through Kie selected, every request failed with `KieError: Failed to parse responses response`: Describe image, video analysis, prompt rewrites and chat routing among them. Kie's Responses endpoint answers with an event stream unless a request turns streaming off, and Videobook did not turn it off. It does now. Opus 5.5 through Kie was not affected. Retry a failed job to run it again.
- An uploaded image stays usable when its automatic description fails. When the analysis provider refused the request, for example an account with no credits left, the image itself was marked failed: its cell showed **Failed** over a picture that was fine, and retrying the job failed at once with `could not claim local lease`, because a failed asset accepts no further work. The job still fails and shows in the Jobs list, while the image stays ready and the job can be retried. For an image already stuck this way, run `doctor` with its `asset_id` and `fix: true`, then retry the job.
- On an Apple silicon Mac, a timeline export no longer goes black partway through a clip. Since 0.11.6, a clip that did not start on the first frame of the timeline showed one frame and then black until twice its start position, because the FFmpeg 6.0 bundled for that platform counts overlay frames differently from the Linux build. The export now switches each clip on and off by time, half a frame either side of its first and last frame, which gives the same frames on every build.
- A failed link download shows what the site said. When a site refused a download and asked for a sign-in, for example YouTube's **Sign in to confirm you're not a bot**, the failure showed the end of yt-dlp's instructions for passing cookies and cut off the refusal itself. Those instructions are now dropped before the message is shortened.
- A link that the site answers with a bot check gets one more try through the research proxy. YouTube answers many server addresses with **Sign in to confirm you're not a bot**, so every YouTube link added on such a server failed. When the server sets `VIDEOBOOK_RESEARCH_PROXY`, a download that is not a research download is repeated through that proxy after a bot check: the server first checks that the proxy answers (10 seconds), then repeats the request for the lookup and the video file, for up to 15 minutes. When the proxy does not answer, the failure keeps the site's refusal and says why the proxy was not tried; when the retry fails, it says what the retry reported. Research downloads keep their own rule, and a playlist's other entries are queued once.

## [0.11.6] - 2026-12-24

### Added

- Choose 24, 25 or 30 fps for a book in the timeline editor or call `set_sequence_frame_rate` with `frame_rate=24`, `25` or `30`. Set the rate before adding clips or captions.
- To keep a take's sound when placing it on the timeline, use `plan_sequence_edit` with `kind=insert` and `audio_policy=preserve-pitch` or `audio_policy=resample`. Video inserts still start muted by default. Both `insert` and `volume` accept `audio_policy`, `gain_db`, `muted`, `fade_in_frames` and `fade_out_frames`. For a clip already on the timeline, use `kind=volume` with its `clip_id` and `muted=false` to turn the sound on. `plan_sequence_edit` refuses sound edits for media without an audio stream.
- Timeline exports can burn in subtitles with the look of `video_graphics`: two lines in different sizes, a box or a shade behind them, a position, an opacity, and Thai and Latin text. Save them on the timeline with `video_graphics` `op=update timeline=true`, as edits or as the document that `op=get` returns for a video, then run `enqueue_sequence_export` with `captions=burn-in`. Times are timeline seconds, so subtitles stay where they are when clips move, and a finished film no longer needs a separate graphics render after every cut. Plain caption cues still export as before, and `captions=sidecar` writes the text of the timed layers to the plain `captions.vtt`.
- Timeline previews in the app (`TimelineEditor` and the sequence preview dialog) now draw the timeline's graphics document (`video_graphics` `timeline=true`) over the video and plain caption cues using the same `GraphicsOverlay` layout and frame-snapped timing as `captions=burn-in` exports.
- Kling 4.5 Preview, #1 on the text, frame and reference boards of 2026-12-23. MachGen (`machgen:Kling-v4.5-preview`) makes a 3 to 45 second clip from text, a first frame, a last frame alone or both, at $0.049 per second at 480p and $0.197 at 1080p; with `duration=-1` the model chooses the length, and the cost is known only afterwards. fal (`fal:kling/v4.5-preview/reference-to-video`) takes 1 to 9 reference images, at $0.066 and $0.246 per second. Both start at 1080p. No default model changes.
- Muse Image 2 on MachGen (`machgen:Muse-Image-2.0`): text to image and edits of up to 10 images, in ten aspect ratios at 1K or 2K, for $0.005 per image.

### Changed

- A film can now have up to 200 timed layers in one `video_graphics` document with `op=update timeline=true`. Up to 24 layers can appear on screen at once. One subtitle can start on the frame where another ends. On a single video, `video_graphics` still allows 24 layers in total.
- Runs on Api City 0.34.0. WaveSpeed Eleven v4 and Eleven v4 Turbo now take up to 5,000 characters, down from 10,000, and refuse longer text before anything is sent; split a longer script into parts. WaveSpeed also raised their prices, to $0.12 and $0.06 per 1,000 characters. The frontier rankings in the model pickers are from 2026-12-23: Muse Video 2 is now #2 for text and references, HappyWan moves to #4, and Kling 4.0 and FLUX 3 Max drop out of the top ten and move to the other models. Default models do not change. Kie Veo 3 and Veo 3 Fast, which Kie retired on 2026-12-09, still open in old cells and point to Veo 3.1 Lite.
- The Jobs page and its header icon are gone: every open job is on the notebook board. Jobs with no cell on the board (search indexing, the jobs of another notebook, jobs whose cell was deleted) share one **Book jobs** tile that lists each with its whole status and disappears when none is open. **View jobs** in the inspector header lists all jobs of the selected cell, finished ones included, with their duration, cost, provider task link and full error. `/jobs` shows the open jobs on the board and says how many are running, queued or failed. Finished jobs with no cell are no longer listed in the app; `list_jobs` still returns them. An old `/jobs` link opens the board.

### Fixed

- A generation can no longer be billed for outputs it does not save. It keeps one output, so an output count above 1 (`num_images`, `n`, `count`, `num_samples`, `num_outputs`, `number_of_songs`, `max_images`) and the series mode of Kling 4.0 Image are refused before anything is sent, with a message that says how many times to run the generation instead; a count of 1 works as before, and the composer offers no more than 1. The layer models `kie:seedream/5-5-layer-decomposition`, `kie:seedream/5-flash-layer-decomposition` and `fal:bytedance/seedream/v5/flash/layerize`, which bill every layer, are refused too and are gone from the pickers; use `analyze_image_subjects`, which keeps every layer.
- Trimming a clip on the timeline without ripple keeps the right part of its source. A plain trim used to leave a video clip a few milliseconds of source, so the export held one frame for the rest of the clip. Now an end trim keeps the in-point, a start trim moves it, speed and reverse are respected, a longer clip takes more source, and a trim past the end of the source is refused with the number of frames that are left. A trim that follows an edit of the same clip's position or speed in one `plan_sequence_edit` batch is refused, so plan it on its own.
- Edit, extend and product-page modes on HappyWan (Kie and Alibaba), fal Seedance 2.5, Nunchux Kling 4.0 Omni, Kling 4.0 Long Image (fal and WaveSpeed) and Google Gemini Omni now lock their mode-defining task, ratio, duration or base-video fields instead of letting control defaults or saved settings replace them; per-mode defaults on Gemini Omni 1.2, Seedance 2.6 frames, xAI Grok Imagine Video (capped at 10 s in References) and MachGen Vidu Q3 Pro now apply in previews and pickers while staying overridable.

### Security

- The lockfile now pins `axios` 1.23.0, `postcss-selector-parser` 7.2.1 and `hono` 4.13.28 to address four Dependabot alerts.

## [0.11.5] - 2026-12-24

### Added

- Seedance 2.6 and Seedance 2.6 Flash on five providers: Kie (`kie:bytedance/seedance-2-6`, `kie:bytedance/seedance-2-6-flash`), fal (`fal:bytedance/seedance-2.6/*` and `fal:bytedance/seedance-2.6/flash/*`), WaveSpeed (`wavespeed:bytedance/seedance-2.6/*` and `wavespeed:bytedance/seedance-2.6-flash/*`), Nunchux (`nunchux:dreamina-seedance-2-6-261215`, `nunchux:dreamina-seedance-2-6-flash-261215`) and MachGen (`machgen:Seedance-2.6`). Make a 4 to 30 second clip with sound from text, a first and last frame, or references: up to 30 images, 10 videos and 10 audio clips, or 10, 5 and 5 on Flash. On Kie, fal, WaveSpeed and MachGen you can also edit a video or extend it. Seedance 2.6 runs at 720p, 1080p or 4k and Flash at 720p or 1080p; there is no 480p and no draft. All start at 1080p, and no default model changes. In chat, naming Seedance 2.6 or 2.6 Flash uses that model, and "Seedance" alone still means 2.5. The cost is estimated before each run, except for fal image-to-video, edit and extend, which show why they have no estimate.
- Separate models for chat and analysis, under **Settings → Chat & analysis**. Chat, the model that answers the composer, is saved in your browser. Analysis is saved on the server for every project and applies to new jobs: notebook analysis, video and image descriptions, prompt and script rewriting, translation, subtitle placement, cut and sound-effect suggestions, post copy and graphics suggestions. Analysis ran only on OpenAI before; it can now also use Kie, xAI, Google AI Studio or Vertex AI. xAI Grok 4.7 (`XAI_API_KEY`) and Gemini 4 Neon with a Google AI Studio key (`GEMINI_API_KEY`) are new for both. The defaults are unchanged: GPT-6 Astra for chat and GPT-5.6 Sol for analysis. If the key of the chosen analysis model is missing, Videobook does not move the job to another provider.
- Provider, model, billing and price are shown wherever you pick or use a chat or analysis model: in Settings, in the composer's model menu and in the book usage panel, which also lists the two active models. Billing is one of three kinds: a usage plan, plan credits then pay-per-use, or pay-per-use. Prices are Api City's rates, per million tokens for chat and analysis models and per second, image or character for media in the usage panel. `list_chat_models` returns the same billing, rates and plan credits.
- **Settings → API credits**: links to your OpenAI and Google AI Studio balances, the monthly API credits that eligible subscriptions include, and your xAI prepaid balance, read when you open Settings or choose Refresh. The xAI balance needs `XAI_MANAGEMENT_API_KEY`, a management key with billing read access for the same team as `XAI_API_KEY`. On a host that already collects provider balances, set `VIDEOBOOK_PROVIDER_BALANCES_FILE` to its JSON snapshot: Settings then lists every provider in it with the time of each reading, and Videobook does not ask Kie, ElevenLabs or xAI itself. A snapshot more than three hours old is ignored.
- `analyze_song`: analyse a song for a lyric video and keep the result on the song asset (`.song-analysis.json`): a variable-tempo beat map with bar lines, sections, drum hits (kick, snare, hat, impacts, risers and fills) and stem envelopes, in the shapes `lyric_video` reads. `op=run` separates the song into six stems with ElevenLabs (drums, bass, vocals, other, piano and guitar, each saved as its own audio asset; the MP3 delay of the stems is measured and removed) unless `stems` names stem assets to use or the song already has stems; with no stems and no `ELEVENLABS_API_KEY` it analyses the mix, marked `mode: mix` and `low_confidence`, with no kick, snare or hat lists. A repeated run returns the cached analysis until the song, its stems, its sheets or its corrections change; `force` analyses again and reuses the stems. `op=get` reads the summary, says what changed since and what the next run would cost, adds raw lists with `include` and a beat-strip picture with `picture`; `op=set_bars` sets the bar phase, a tempo hint or a tempo range against the corrections revision and re-derives bars, sections and hits. With `lyrics_asset_id` (the lyric sheet as sung, a script asset) `run` aligns the sheet's words to the vocal stem, or the mix without stems, with ElevenLabs forced alignment on a 16 kHz mono FLAC with the stem's MP3 delay removed, keeps the raw response in `.song-alignment.json`, and fills the words (words the service skipped are interpolated inside their line), the sections from the sheet's tags, the display lyrics (from `display_asset_id`, the display sheet, or the lyric sheet's own lines) and a ranked ear-check list of lines to check by hand. A sheet with digits or symbols, or a display line that does not consume its lyric line's sung words, is refused before anything is paid, and an unchanged sheet reuses the alignment. `check_sung: true` also transcribes the vocal with ElevenLabs Scribe and lists the lines where the take sings other words than the sheet. Stem separation, forced alignment and the sung check are the paid parts, each only when not cached. ElevenLabs publishes no price for stem separation: it bills credits (about 26.5 a second of song in one measurement), so its usage row is unpriced and a run that separates returns `cost_usd: null` with the priced parts in `priced_usd`. Forced alignment and Scribe are priced at 0.20 USD an hour of song. `op=fix_words` times a word by hand (both times, one of them, or a shift) or shifts a whole line, `op=set_sections` replaces every section (by seconds, bar or lyric line; `null` names them from the tags again) and `op=fix_hits` adds or drops impacts; each writes against the corrections revision, is kept on the song and applied every time the analysis is built, so it survives `force` and a new alignment, and a word fix whose word left the sheet is kept and listed as orphaned instead of moving to another word. Lyric lines count from 0 in every result and argument, the ear-check messages included. `get`, `set_bars`, `fix_words`, `set_sections` and `fix_hits` are free.
- `lyric_video`: a lyric music video for a song, drawn by Claudia's lyric engine. It reads the analysis `analyze_song` keeps on the song (beats, sections, hits, timed words and display lines) and keeps a storyboard on the song asset: `draft` cuts a first one on beats with every lyric line typed, `update` edits shots, their sources (footage segments, a still, or nothing for a drawn shot) and their devices against the storyboard's revision and saves nothing when an edit is invalid, and `audit` lists the shots to fix. `devices` lists the device kinds the engine draws (46 at the vendored commit), each with its aliases, role, timing keys, params and an example; the first call boots the engine once and later calls answer from memory. `check` draws only the frames it needs, the middle of each shot and the moment each sung word should be on screen, and returns the engine's warnings and errors (an unknown device kind, a word keyed outside its shot, a malformed param), missing media, fonts that failed, the lyric gate (`6/6` when every sung token is drawn), the layers drawn at each shot's middle frame, and one picture with a tile per shot labelled with its id and time. It saves nothing in the book and takes seconds for a short song. `render` runs in the background: every frame is drawn, the video is encoded as a BT.709 H.264 master with the song and checked, and it goes into a new cell beside the song; a later render replaces the video in that cell and keeps the earlier ones as its versions. `status` reports the frames done and total and an estimate of the seconds left, updated after every chunk of 240 frames. Drawn frames are kept with the song until the video is saved, so calling `render` again with the same `request_id` after a failure, a cancel, an expired lease or a restart draws only the missing frames (`frames_reused` and `frames_drawn` in the result); a change to the storyboard, the analysis, the footage, the size or the frame rate needs a new request and draws every frame again. A render fails and names the problem when media is missing, a lyric token is not on screen, the encode check fails or the picture flashes more than 3 times a second; `allow_failed` keeps the video, labelled a draft. `draft`, `audit`, `check` and `render` refuse while the analysis is missing, has no timed words or is stale (the song, its stems, its lyric or display sheet or its corrections changed since it was made), and name the `analyze_song` call to make. The video's `lyric-video` metadata names the analysis it was drawn from, and its `lyric-video-checks.json` lists the frame on which each lyric token first appears. Free.
- More lip-sync models for `generate_video` (`list_generation_models operation=lip_sync`): Kie LongCat Avatar 1.6 (`kie:longcat/avatar-1-6`, a talking or singing video as long as the audio, 0.06 USD per second at 720p or 0.03 at 480p) and Kie Wan 2.2 speech-to-video (`kie:wan/2-2-a14b-speech-to-video-turbo`, a prompt plus a still and a voice, 5 s by default from `num_frames` / `frames_per_second`, 0.12 USD per second at 720p). fal HeyGen Avatar 4 image-to-video is listed under lip sync too: an audio ref replaces its voice and script.
- Three talking-avatar models on Kie, also under `operation=lip_sync`: Kling AI Avatar (`kie:kling/ai-avatar-standard`, about 0.05 USD per second), Kling AI Avatar Pro (`kie:kling/ai-avatar-pro`, about 0.10) and InfiniTalk (`kie:infinitalk/from-audio`, 0.06 USD per second at 720p or 0.015 at 480p). Each takes one still, one voice or song and a prompt, and makes a video as long as the audio.
- Muse Video 2.0 on Kie (`kie:muse/video-2-0`): text to video, a first frame, references, a video edit and an extension of a video. Muse Video 2 stays available through fal and WaveSpeed.
- `watch_video`: play a video with its sound to OpenAI's GPT-Live-1.2 once, in real time, and get the transcript of its spoken answer to a question about what it saw and heard (default: describe it shot by shot and name anything that looks or sounds wrong). Unlike `analyze_video`, which reads sampled frames and the transcript, the model takes picture and sound together. A call watches up to 180 s (`start` and `end` pick a part), takes the clip's length plus about 40 s and is billed per second of session at 0.07 USD a minute; the result reports `billed_seconds` and `cost_usd`, and the same question about the same video returns the saved answer unless `force` is set. GPT-Live samples and resizes frames and keeps time loosely, so treat a verdict on lip sync or timing as an opinion to check. Needs `OPENAI_API_KEY`; the server streams over WebRTC (UDP) to OpenAI.
- Three more built-in sounds for `/sfx`, `apply_builtin_sfx`, `/zoom` and the browser preview: `vine_boom` (the Vine boom, 4.4 s), `oh_no` (the TikTok "oh no" hook, 5.5 s) and `tiptoes` (Kevin MacLeod's "Monkeys Spinning Monkeys", 2 min 5 s of music). A sound longer than the video plays until the video ends. Unlike the other bundled recordings these are not public domain: `tiptoes` is CC BY 4.0, so a published video that uses it must credit Kevin MacLeod (incompetech.com), and `server/src/sound-effects/SOURCES.md` lists the terms of the other two.

### Removed

- The local graphics remover is gone: the `remove_video_graphics` tool, `/remove-graphics` (with `/remove-osg` and `/remove-titles`), the chat route that opened it and its PaddleOCR and LaMa model downloads. Cleaned copies already in a book stay, with their `Clean OSG` step and source credit. To hide burned-in text, cover it with a box layer in `video_graphics`. The package no longer depends on `onnxruntime-node` directly; it is still installed for semantic search through `videobook-engine`.
- Kimi is no longer a chat model: the Kimi K3 choice (`kimicoding:k3`), the `KIMI_CODING_API_KEY` setting and the `check_kimi_coding_api` tool are gone. A browser that had Kimi K3 selected moves to the default chat model.
- Models that fal has withdrawn are gone from the pickers and `list_generation_models`: GPT Image 1.5 (`fal:fal-ai/gpt-image-1.5`, `fal:fal-ai/gpt-image-1.5/edit`), Kandinsky 6 Lite (`fal:fal-ai/kandinsky6-lite/text-to-video`, `fal:fal-ai/kandinsky6-lite/image-to-video`), Kandinsky 6 video upscaling (`fal:fal-ai/kandinsky6-vsr`, `fal:fal-ai/kandinsky6-vsr/lite`), the H3 Max styles (`fal:minimax/h3-max/styles/16bit-pixel`, `fal:minimax/h3-max/styles/hand-drawn`, `fal:minimax/h3-max/styles/low-poly`, `fal:minimax/h3-max/styles/retro-toon-70s`, `fal:minimax/h3-max/styles/vhs`) and Boreal (`fal:creatify/boreal`). Media already made with them stays. Kandinsky 6.0 Pro is still offered.

### Changed

- A job shows on the notebook board, at the place of its result, with its whole status: what it is, provider and model, queue position or running time, cost, attempt, the error and its code, and the provider's task link. A job whose result will be a new cell (subtitles, graphics, a lyric video, cut or joined clips, extracted audio or frames) gets a temporary tile on the square where the cell will land, and the result replaces it. Cancel, Retry, Continue, Switch model and Omit are on the tile. A failed or cancelled job stays until you retry or dismiss it. The board also follows jobs while a long edit is still running.
- Post copy (`draft_post_copy`) and graphics suggestions (`suggest_graphics`) run on the analysis model you choose in Settings. Before, they always ran on GPT-6 Astra with your OpenAI key. The post sheet names the model it uses, and notebook links made from chat are labelled Chat instead of Astra.
- `remake_video` and the nightly TikTok remake put the monitor lizards in the background. The Nano Banana 3 frame prompt now asks for "monitor lizards in the background of the scene, behind the main person", and the Omni 1.2 Flash edit (and its MiniMax H3 fallback) keeps them "from @image1 in the background". Before, the prompts said only "add monitor lizards to the scene", so they could end up beside or in front of the main person.
- Save to iPhone writes straight into iCloud Drive › Videobook, with no subfolders. The clip and its caption are named by the date and time of the save, then the book, such as `2026-12-21 14.32 komodo-dance.mp4` and `2026-12-21 14.32 komodo-dance.txt`, so the newest clip sorts last. The time is the browser's local time. The delivery sheet no longer has a Folder field: `post to=icloud` drops `folder` and takes an optional `time_zone` (an IANA name such as `Asia/Bangkok`) instead. A name already in use gets a number instead of replacing that file. Saving a Post again writes it again if its files were deleted. Posts saved into a folder before this change move to the flat layout when saved again.
- On a server without iCloud Drive, a save counts as uploaded once the sync relay has moved its files out of the outbox. The relay's `.videobook-icloud-uploaded` file only marks that the relay is running; Videobook no longer reads the file list in it.
- Upgraded all `@apicity/*` dependencies to `^0.33.14`. The image-editing board is now the 2026-12-20 one, where GPT Image 2.5 Sunburst is #3 and GPT Image 2.6 Flare is #4.
- The web UI loads with about a quarter of the bytes. The build writes a brotli copy of each JavaScript and CSS asset, and `videobook serve` sends it to browsers that accept `br`, so opening the UI transfers about 1 MB instead of 4.2 MB. Other clients and range requests still get the original file.

### Fixed

- Changing a setting of a Kie Seedance 2.5 Edit video cell keeps the aspect ratio and duration you chose for its other types. Before, the cell was saved with the edit's own `adaptive` and `-1`, and they stayed when you switched back.
- Opening a saved generation cell whose model is no longer in the catalog keeps that model selected and says so ("fal:creatify/boreal is no longer available. Choose a replacement model.") with Generate disabled, instead of silently switching the cell to another model of the same kind. A chat run of such a cell and `plan_notebook_generation` name the missing model too. A saved cell on a model that is hidden from the pickers but still runs (an older Nano Banana, Vidu Q3 and the like) keeps its model and can run it; `list_notebook_actions` lists those models only for cells that already use them.
- `splice_video` with `overlap 0` keeps every frame: the output holds the sum of the clips' frames and each cut falls on the frames before it. Clips whose audio decodes a few milliseconds past their last frame (Kie LTX 2.5 Fast outputs, for one) used to push every later clip one frame late after a few joins: five clips of 686 frames came out at 687. The clips are now joined in one pass, each encoded once, with each clip's audio fitted to its own frames.
- A Kie task that answers `fail` with code 500 and no completion time (seen as "ConnectException: Operation timed out") now fails its asset with Kie's message and code after two minutes of `fail` answers, instead of staying `generating` until the 30-minute timeout. A task that does time out while Kie's last answer was `fail` keeps that message and code in its error. Nothing is resubmitted automatically; use `retry_job` to send it again.

## [0.11.4] - 2026-12-19

### Changed

- Research no longer runs on the server's own clock. The once-a-minute poll that sampled, cut, retried, deleted and remade is gone, so a server, `videobook run` or `videobook mcp` starts no research by itself. Call `videobook run --timeout 1800 trending_research op=advance` on your own cadence (an agent team, cron) to queue everything the timetables have due; a late pass catches up without duplicating a job. Until something calls it, a schedule that is on does nothing.

### Added

- Api City 0.33.8 image, video and audio generation models across existing providers: Meta Muse Video 2 (`fal:meta/muse-video-2/*` and `wavespeed:meta/muse-video-2/*`, #1 on `t2v`/`v2v`/`r2v` and #3 on `i2v`), Meta Muse Image (`fal:meta/muse-image/*`), PixVerse V7 on Kie, fal and WaveSpeed, HappyWan and HappyWan Prime on Alibaba, fal and WaveSpeed, FLUX 3.1 Video on fal and WaveSpeed, FLUX 3.1 Image on WaveSpeed, fal MAGI-2, MachGen `Kling-v4`, `MiniMax-H3/recast`, `MAI-Image-2.7` and `MAI-Image-2.7-Flash`, WaveSpeed Wan 3.0/Prime Extend, Seedance 2.5 Flash Turbo & Motion Control and MiniMax H3 tiers, Nano Banana 3 Upscale on Kie and WaveSpeed, and 30 new audio generation models across Kie (Suno V6, Eleven v4/Turbo), fal (ElevenLabs Music, MiniMax Music 2.5+, Lyria 3 Pro/3.5, Mureka, Qwen-Audio-3.1-TTS-Plus, HeyGen Voice), WaveSpeed (14 speech and music endpoints), Alibaba (`qwen-audio-3.1-tts-plus`/`flash`) and Google Vertex (`gemini-3.8-flash-tts`).
- Api City 0.33.9 additions: MachGen speech and dialogue models `machgen:Eleven-v4`, `machgen:Fish-S3-Pro` and `machgen:Fish-Drama-3` (`generate_audio`; each also as `<model>/dialogue`, which speaks one prompt or a list of `turns` in up to 10 voices), priced per character (Eleven v4) or per UTF-8 byte (Fish Audio) and stored as MP3; Kie HappyWan Prime's 4K tier with `dynamic_range` `hdr` at 4K and the 4K-only `UHD` and `DCI` aspect ratios, while its default stays 1080P; and fal Krea 3 `reasoning_level` `high`.
- `trending_research` `op=advance` queues what every schedule has due and returns the job keys per schedule. `op=settle` runs one retry and substitution pass for a cut's downloads and reports whether they have settled, and `op=retention` applies the retention rule for a date. Both were reachable only through the removed poll. `/trending advance`, `/trending settle` and `/trending retention` do the same from chat.
- `remake_video` remakes one video the way the nightly TikTok remake does, on Flow2API only: `videobook run remake_video book_id=<id> url=<link>`, or `asset_id=` for a video already in the book. It runs the same checks, muted 15 s trim, Nano Banana 3 frame, Omni 1.2 Flash edit, source sound, credit graphics and TikTok draft Post, with up to four attempts for each generation and no paid fallback. The character and own handle come from the research schedule's saved remake setting unless `character_asset_id` is given. `op=status` reports the steps, a remake that stopped on a Flow2API outage goes on when the call is repeated, and `retry_failed=true` starts failed steps again.
- `contact_sheet` returns one picture of a video's frames between `start` and `end`, each labelled with its time, to find the moment for a cut, a sound or a zoom. Give `interval` or `count`; `grid=true` draws tenths of the frame for reading `focus_x` and `focus_y`. It is read-only and saves nothing in the book.
- `audio_levels` measures how loud a video or audio asset is: its overall level, its peak and a level for each time window, in dBFS. With `before_commit` or `before_asset_id` it lines the two versions up and lists what an edit added, each span with its level against the audio that was already there.
- `zoom_video preview=true` changes nothing and returns each zoom's visible area with a picture of the whole frame and the held frames, so the framing can be checked before the encode. `sound_volume` (0 to 100, default 70) sets the volume of a zoom's sounds.
- `zoom_video` and `apply_builtin_sfx` take `output: "new"`, which keeps the source and edits a copy placed beside it (`name` labels the copy).
- A tool result can carry pictures. MCP clients receive them as image content after the text.
- `videobook run` saves each picture a tool returns to a file and prints `Picture saved to <path>`; `--out <path>` chooses the file.
- `videobook run` reads an argument from a file: `--file key=path` (JSON when it parses, else text) and `--base64 key=path`, so `upload_file` takes a file without building base64 in the shell, where a command line stops near 1 MB.
- `generate_image`, `generate_video` and `generate_audio` take `retries` (0 to 3): the same request is sent again after a passing failure such as a timeout or a dropped connection, never after a refusal. It applies to providers that do not charge for an attempt (`flow2api`); the failed attempts are recorded on the asset as `generation-attempts`.
- `download_video use_chrome_profile=true` downloads a TikTok post that needs a signed-in viewer with the configured Chrome profile on the first try, instead of failing first and needing `retry_job`.

### Changed

- Upgraded all `@apicity/*` dependencies to `^0.33.9` and refreshed the frontier leaderboards to the 2026-12-18 image and 2026-12-17 video snapshots: GPT Image 2.5 Flare now ranks #4 on `t2i` and #5 on `i2i`, ahead of Nano Banana 3 (#5 and #6).
- fal Krea 3 is estimated per image (0.03 USD up to 1K, 0.06 USD above, 0.05 / 0.08 USD at `reasoning_level` `high`) instead of per megapixel, and WaveSpeed Muse Video 2 at Api City 0.33.9's 0.08 USD per second.
- The nightly TikTok remake no longer switches a frame or an edit to its paid Kie model as soon as Flow2API is unavailable (a signed-out account, no available token, a connection error). With `KIE_API_KEY` set it now waits 30 minutes and tries Flow2API again, as it does without the key, and uses Kie for an outage only when Flow2API is still unavailable after the sixteenth wait in a row. A step still falls back to Kie after two failed Flow2API attempts.

### Fixed

- `videobook run` and `videobook mcp` no longer fail with "fetch failed" when one tool call or wait takes more than five minutes. The server answers a tool call when the tool finishes, and Node's fetch gives up waiting for response headers after 300 s; both commands now reach the server without that limit.

## [0.11.3] - 2026-12-17

### Added

- `/mute @a3` makes a copy of a video cell with no audio track in a new cell beside it, wired to the source, which keeps its audio. It is also on a video cell's menu as "Make muted copy". Behind it, `trim_video` takes `audio: "remove"` with `output: "new"`; with no range it copies the whole picture unchanged, and with a range it trims as usual and drops the audio. The copy starts no transcription, analysis or tagging.

### Changed

- The nightly TikTok remake now runs on Flow2API first (requiring `FLOW2API_BASE_URL`, `FLOW2API_API_KEY` and `remake.character`, with no USD budget or model list) and walks ranked clips until three videos are finished, replacing the previous single-clip workflow that used ElevenLabs transcription and an OpenAI vision check before paid Kie/fal takes or the `remake.models: ["flow2api:omni-1.2-flash"]` opt-in. Free local checks screen candidates (near 9:16, at least 5 s long, and captions not mentioning children, pets, lip sync, cosplay or lyrics; no scene-cut check), and each passing clip gets its own notebook row and is remade from a muted trim of at most its first 15 s (capped by frame count and re-checked so variable-frame-rate or fractional-fps clips never run over or keep audio). The Nano Banana 3 frame prompt swaps the character and adds monitor lizards to the scene, the Omni 1.2 Flash edit keeps them, and each finished video gets the source clip's audio back; the first finished video gets creator-credit graphics and a TikTok draft Post while the others stay in the notebook. With `KIE_API_KEY` set, a frame or video that Flow2API fails twice, or cannot take at all, falls back to a paid Kie model for up to two attempts: GPT Image 2.6 Sunburst for the frame and MiniMax H3 reference-to-video for the video. Without the key, each step gets up to four Flow2API attempts (a refusal or failure fails only its clip, and a restart-interrupted step counts as one attempt) and Flow2API outages wait 30 minutes (up to 16 times, never past the next cut), while a video-only outage keeps making frames, for up to three clips in all, before waiting. Earlier remake records still count for the skip list and are not resumed automatically; an on-demand `trending_research` `op: "remake"` replaces them.
- TikTok research (`trending_research`) no longer makes paid AI calls: `ranking: "authentic"` screens candidates locally and ranks them on earned engagement alone, keeping runners-up in that order so `substitute_failures: true` works on authentic cuts without a judge, and every research download skips automatic transcription, translation, analysis and paid tagging. `criteria` now keeps only `minViews`, `maxAgeDays` and `maxDurationSeconds`, dropping older stored keys on the next save.
- The published `videobook` package manifest (`server/package.json`) restores the `repository` field pointing to `https://github.com/justintanner/videobook` (`server/` directory), so the npm package page links to the repository again.
- A video's default on-screen graphics credit the account it was downloaded from: the handle reads `jtbkk + pomkondeena` instead of `jtbkk` alone, in the starting look, the starter layouts and templates applied to that video. A video with no known source, or one from the book's own account, keeps the handle alone, and so does the watermark look. The built-in TikTok title block now starts at 80% opacity. Graphics already saved on a video are not changed; the editor's Credit field offers the new handle as a suggestion.
- When Google Flow refuses a Flow2API generation, the failed cell explains it in English and says what to change, instead of showing Flow2API's Chinese message cut off after a "(502)". This covers the audio filter, the public-figure filter, the content filter, other `PUBLIC_ERROR_*` filters, and `PUBLIC_ERROR_SPEECH_EDIT` (Google refused to edit speech in a clip). These count as content refusals, so the cell shows no provider prefix, and the original Flow2API text is kept in the asset's `provider-refusal` record. Other Flow2API errors are shown as they are.
- MCP agents no longer see `book_archive`, `chat`, `record_prompt`, `remember_generation_provider` or `slash_commands`, and neither do `videobook mcp`, `videobook run` and `videobook tools`. The web app and `videobook export-book` / `import-book` reach them by sending the header `X-Videobook-Client: app`. `list_workspace_actions` also leaves them out of the actions and tool coverage it returns to agents.
- Every tool names the asset it works on `asset_id`, with no aliases for the old names: `artifact_id` became `asset_id` on `get_image_subject_map`, `analyze_image_subjects`, `edit_image_subjects`, `retry_ingest`, `get_search_coverage` and `list_media_streams`; `source_asset_id` became `asset_id` on `detect_scenes`; `artifact_ref` on `set_notebook_media_slot` and `asset_ref` on `rewrite_prompt` became `asset_id`; `source_artifact_id` became `source_asset_id` on `prepare_search_reference`, `attach_library_asset` and `ensure_notebook_workflow_scaffold`; `expected_output_artifact_id` became `expected_output_asset_id` and `exclude_artifact_ids` became `exclude_asset_ids`.
- `extract_frame` and `extract_audio` also extract from a notebook cell: pass `notebook_id` and `cell_id` instead of `asset_id` to get a new cell wired to its source. `frame` (or `timestamp`) and `range {start_s, duration_s}` work the same in both modes.
- `retry_job` takes `job_id` or `asset_id`. With an asset it retries the asset's latest failed or aborted job, or replays its failed generation, and it clears the asset's error before running again.
- `create_entity` takes `image_asset_ids` for a character, and `rewrite_script` takes `content` to replace a script's text without a model call.

### Removed

- Eighteen MCP tools that duplicated others, with no aliases: `get_timeline` and `set_timeline` (use `get_primary_sequence` and `plan_sequence_edit`), `retry_generation` (`retry_job`), `plan_generation_insert` and `continue_queued_insert` (`plan_notebook_generation` and `continue_notebook_generation`), `recover_asset` and `clean_failed_assets` (`doctor` with `fix` or `clean`), `create_character`, `set_character_metadata` and `reorder_character_images` (`create_entity` and `update_entity`), `update_script` (`rewrite_script` with `content`), `analyze_editing_moments` and `get_editing_moments` (`detect_scenes`), `extract_notebook_frame` and `extract_notebook_audio` (`extract_frame` and `extract_audio`), and `mark_asset_seen`, `release_search_reference` and `register_search_manifest`, which nothing called.
- Support for character folders, the artifacts `create_character` used to make. Characters are `create_entity` entities with `image_asset_ids`. Old books keep their folders and files, but an upload to `/api/books/<book>/upload` accepts `targetAssetId` only together with `failedDownloadJobId` to recover a failed download, a folder no longer shows its first image as its thumbnail, and `search_moments`, `pin_search_moment`, `send_search_moment_to_sequence` and `replace_sequence_clip_with_search_moment` no longer accept `character` as an artifact kind.
- The auto-edit feature: the `edit_video` MCP tool (Crash replay and learned `auto-edit.styles.v1` presets; video-generation `edit_video` operations on `generate_video` are unchanged), the `/edit` slash command and its `/auto-edit` and `/edit-cold-open` aliases, the `show_edit` chat/voice view action, the `open_edit` UI action, the Edit sheet, the video cell menu's `Edit` entry and the `Edit` lineage step. No replacement for preset-based auto-editing or style learning; use the timeline editor (`plan_sequence_edit`) or individual video tools (`trim_video`, `split_video`, `change_video_speed`, `zoom_video`, `apply_builtin_sfx`) instead.
- The `analyze_jokes` MCP tool, the `/analyze-jokes` slash command, its `jokes` sidecar analysis job and its `estimate_cost` entry (no replacement).
- Paid TikTok research options on `trending_research`: `criteria.brief`, `criteria.eventFocus` (along with the Thai holiday calendar and live-signal brief) and `criteria.judgeLimit` (along with the OpenAI `gpt-5.6-sol` judge, cover fetching and verdict cache), `downstream` (`transcribe`, `translateTo`, `analyze`), and `archive_top_clips` (automatic `archive_clip` archival before retention deletes expired day books), as well as the `judge`, `eventContext`, `retention.archiveTopClips` and `funnel.checked` / `funnel.fit` fields from `op: "status"`. No replacement for automatic paid judging, event briefs, downstream processing or archival; run transcription, analysis or `archive_clip` manually on a clip when needed.
- Paid nightly remake options and lookup commands on `trending_research`: `op: "remake_history"` and `videobook doctor`'s `Remake history` check (no replacement), `remake.nightlyBudgetUsd` (no replacement), `remake.models` (replaced by the fixed Flow2API-first pipeline with automatic Kie fallback when `KIE_API_KEY` is set; no replacement for Wan 3.0, fal HeyGen or multi-model comparisons), and `finish_model` on `op: "remake"` (no replacement; the first finished video finishes automatically), along with `remake.models` and USD budget/spend fields (`nightlyBudgetUsd`, `spendUsd`, `remakeSpendUsd`, `pendingEstimateUsd`, `spendNight`, `finishModel`) from `op: "status"` / `op: "remake"` (`op: "status"` now always shows `remake.flow` with `configured`, `imageModel` and `videoModel`, no longer with `nightlyVideoLimit` and `nightlyImageLimit`, and adds `remake.fallback`; `remake.lastRun` lists per-clip `clips` and `finished` instead of `takes` and `selectedTakeModel`).

### Fixed

- `restore_asset_version` on a deleted video or audio asset registers its media streams again. Before, `plan_sequence_edit` refused the restored asset with "Wait for the current source media to finish processing" for good.
- A Flow2API generation that took more than 5 minutes failed with "fetch failed" even when Google Flow finished it, because Node's `fetch` stops waiting for response headers after 300 seconds and Flow2API answers only when the media is ready. Flow2API calls now wait until Videobook's own limit (25 minutes for a video, 5 for an image).
- Flow2API image models (Nano Banana 3, Nano Banana 2.1, Nano Banana 2 Lite and Nano Banana Pro) now describe `image_size` as `1K/2K: Free+; 4K: Ult or Ultra; 8K: Ultra` instead of `4K: Plus+`, which Flow2API refuses on Plus accounts.
- `videobook tools` without a running server now lists tool parameters that have defaults (such as `doctor`'s `fix`, `gc` and `clean`, `force`, and `dry_run`) as optional (`[name]`) instead of required (`<name>`), matching `tools/list`. Also removed the unregistered `tag_assets` name from `estimate_cost`, and clarified that `get_book` reads the book named by `book_id` and that `rename_all` with `dry_run` (and no `renames`) spends OpenAI tokens.
- Nightly remakes now treat a signed-out Flow2API account (`HTTP Error 401`/`403`, `User is not authenticated`, and Flow2API's Chinese no-token and no-signed-in-account responses) as a Flow2API outage instead of burning a clip's generation attempts: with `KIE_API_KEY` set the step switches to its Kie fallback at once, and without it the step returns to pending without spending an attempt and waits 30 minutes for Flow2API to recover.

## [0.11.2] - 2026-12-14

### Added

- Nano Banana 3 for text-to-image and image editing on Kie, fal, WaveSpeed, Nunchux and Google (Vertex), and in the image editor as Nano Banana 3 Edit on all five. It starts at 2K and goes up to 8K (4K on Nunchux), takes up to 14 images, and on Kie offers a Background setting (auto, transparent or opaque). Kie, WaveSpeed and Nunchux show its price before a run ($0.03, $0.06 and $0.0504 at 2K); fal and Google bill by tokens and are priced after the call.
- Veo 3.1 Lite on Kie (`kie:veo3_lite`), for text and image to video at $0.15, $0.175 or $0.75 a video at 720p, 1080p or 4K.
- Nano Banana 3 on Kie takes a connected video (a public YouTube link or an MP4, MOV or WebM file) and a Mask image (white areas are redrawn, black areas kept) along with its images, and offers an Output format setting (auto, PNG, JPEG or WebP). A mask needs the aspect ratio set to auto and cannot be combined with a video; otherwise the run is refused before any call, with a message that says so. Prices stay $0.02 to $0.09 an image.
- Astra, the model that routes composer requests, can run on several providers and models: GPT-6.3 Astra and GPT-6 Astra on OpenAI and on Kie, Claude Opus 5.5 on Anthropic and Kie, Claude Fable 5.2 on Anthropic, Gemini 4 Neon on Google (Vertex) with extra-high thinking, and Kimi K3 on a Kimi Coding plan. Settings has an Astra section that lists each route with its provider, model and thinking level, marks it as a usage plan or paid, and disables a route whose key is not set; the composer's model menu lists the same routes. Every AI provider key in Settings is also marked as a usage plan (Kimi Coding, Flow2API) or paid. `ANTHROPIC_API_KEY` is a new managed key. `list_chat_models` returns each route's provider, model, billing and availability, and `chat` takes the route as `model` (the old `gpt-6-astra` still selects the OpenAI route). Every paid route's chat calls are recorded in usage at its token rate, and `estimate_cost` forecasts a `chat` call on the route its `model` names: OpenAI and Anthropic routes at their own rates and the Kimi Coding plan as free, while the Kie and Google routes, which Api City cannot forecast, keep the GPT-6 Astra forecast.
- Flow2API, a self-hosted bridge to Google Flow, as a media provider: Nano Banana 3, Nano Banana 2 (Flash and Flash Lite), Nano Banana Pro, Gemini Omni 1.2 Flash and Veo 3.1 (Fast, Quality and Lite). Set `FLOW2API_API_KEY` and `FLOW2API_BASE_URL` to use it; with both set, new image cells, video cells and image editor edits default to Flow2API's Nano Banana 3 and Omni 1.2 Flash instead of Kie. Omni 1.2 Flash on Flow2API also edits a book video (one clip and up to three reference images) and keeps the clip's length. Flow2API runs on Google Flow credits, so its usage rows carry no price.
- The nightly trending scan links each delivered TikTok Post to the video it became on the account (the remake `ownHandle`, else the saved TikTok watermark handle) and records its views, likes, replies, shares and bookmarks each night for 28 days. `trending_research` `op=scan_posts` runs the scan on demand, and `op=status` reports it.
- A research schedule whose `remake.models` is only `flow2api:omni-1.2-flash` runs on Google Flow credits alone: it keeps the free feeds, sets the paid judge limit and the budget to zero, turns off archival, transcription, translation and paid analysis, and makes up to four Omni 1.2 Flash edits of the night's clip from a Nano Banana 3 character swap ([research-books.md](../docs/research-books.md)).

### Changed

- Nightly research remakes now walk past `topN` and the substitution runners-up through every remaining ranked fit clip from the night's cut (stored in a separate per-date pool on the control book so day books, substitution, and `op=status` stay unchanged) until a clip passes or the existing 12-paid-check limit is reached.
- New image cells, Lightning scenes, chat image generation and the image editor now default to Nano Banana 3 on Kie (9:16 at 2K, $0.03 per image) instead of Nano Banana 2.1, and new video cells, Lightning videos and chat video generation to Gemini Omni 1.2 Flash on Kie pinned to 1080p ($0.05/s; 9:16 and 12 s for text/references, 10 s for frames, and auto aspect with omitted duration for video edits) instead of Seedance 2.5. Nano Banana 3 on Kie has no output format setting, so a default edit in the image editor comes back as a JPEG and is stored as a PNG, where Nano Banana 2.1 was asked for a PNG. Workflow scene animation between a first and a last frame stays on Seedance 2.5 (Kie). Cells, books and edits that already name a model keep it, and Google (Vertex) and every other provider stay in the pickers.
- The generation pickers in the cell editor, the chat generation review, the Actions sheet and the fullscreen image editor now ask for the provider first and list only that provider's models, so with the new defaults they open on Kie and its models. Each variant, such as Seedance 2.5 · US, is its own model row, and the Type select still switches between a model's endpoints. Switching provider keeps the current model when the new provider serves it, else picks that provider's best ranked model that fits the inputs.
- Updated `@apicity/*` dependencies to `^0.32.5`: new rates for fal HeyGen Video 1 (a 12 s 1080p video now quotes $0.90 instead of $0.72), WaveSpeed Wan 3.0 Prime ($0.28 a second at 1080p instead of $0.30), fal MiniMax H3 Max insert-video ($0.08 a second at 768p instead of $0.06) and Kie Gemini Omni (per second), and frontier boards refreshed to `2026-12-09`, where Nano Banana 3 ranks fourth for text-to-image and fifth for image editing.
- Updated `@apicity/*` dependencies to `^0.33.0`: fal MiniMax H3 Max Turbo reference-to-video quotes half its old rate ($0.08 a second at 1080P, so a 12 s video is $0.96 instead of $1.92), ElevenLabs Scribe v2 transcription is estimated at $0.20 an hour instead of $0.22, and the frontier boards are refreshed to `2026-12-11`: Nano Banana 3 moves to fifth for text-to-image and GPT Image 2.5 Flare to fourth, MAGI-2 leads image-to-video ahead of Seedance 2.5 (now second there and fifth for reference-to-video), HeyGen Video 1 ranks again for text-to-video (10th) and reference-to-video (7th), and MiniMax H3 Max and H3 Max Turbo leave both boards. Rankings stay on the six image and video boards; Api City's new speech and music boards are not shown.
- Updated `@apicity/*` dependencies to `^0.33.1` and added `@apicity/anthropic`. No price moves; the frontier boards are refreshed to `2026-12-12`: Seedance 2.5 is third for image-to-video and fourth for reference-to-video, MAGI-2 second for image-to-video and off text-to-video, Kling 4.0 seventh and MiniMax H3 eighth for image-to-video, HeyGen Video 1 off text-to-video and tenth for reference-to-video, and MiniMax H3 Max and H3 Max Turbo back at tenth for text-to-video and seventh for reference-to-video.
- Kie Nano Banana 3 requests now send `output_format: "auto"`, Kie's default, and image editor edits on Kie Nano Banana 3 ask for PNG, as edits on the other models that offer PNG already do.
- fal ElevenLabs Music v2.5, Eleven v4, Eleven v4 Turbo, Gemini 3.8 Flash TTS and Gemini 3.8 Flash Lite TTS offer fal's safety checker setting, sent on by default as fal's own default.
- A Kie Gemini Omni video edit is quoted, authorized and recorded by the length of its source video, which Kie now bills, instead of the requested duration. Without a known source length the quote shows a warning and no price.
- Updated `@apicity/*` dependencies to `^0.33.2`: WaveSpeed Nano Banana 3 costs less (a 2K image $0.06 instead of $0.07, a one-image edit $0.062 instead of $0.075), and the frontier boards are refreshed to `2026-12-13`: Seedance 2.5 is second for image-to-video and third for reference-to-video, MAGI-2 is back at tenth for text-to-video and third for image-to-video, Gemini Omni 1.2 Flash leaves text-to-video and reference-to-video, Seedance 2.5 Flash is back at tenth for reference-to-video, Kling 4.0 is eighth for reference-to-video, and MiniMax H3 Max and H3 Max Turbo are ninth for text-to-video and sixth for reference-to-video.
- Nightly remakes default to one take on Kie: Nano Banana 3 swaps the character into the clip's first frame, then Gemini Omni 1.2 Flash edits the source clip with that frame and the character image as references, at the clip's length up to 15 s. MiniMax H3, Wan 3.0 and HeyGen remain available as comparison models.
- Nightly remakes check candidates more strictly before paying for video: clips that are not near 9:16 or have a scene cut inside the window are rejected locally, candidates with sound are transcribed with ElevenLabs Scribe v2 (counted in the nightly budget), and clips where the swapped person speaks, the joke depends on speech or lyrics, or the subject is an animal or a child are rejected. Up to 12 candidates are checked (was 8), and a night with no suitable clip makes no takes.
- Nightly remake takes carry the audio of the trimmed source clip instead of the generated soundtrack, trimmed or padded with silence to the take's length, and Wan 3.0 is called with audio off at the same price.
- Nightly cuts and remakes skip a clip that an earlier night's remake already used.
- Book media is served with byte ranges and year-long caching, and tiles and previews load resized image thumbnails.
- Screens, panels and media show loading skeletons while they load, and actions animate when they start and finish.
- Open Graph link previews are read with htmlparser2, so the package no longer installs `@devmehq/open-graph-extractor`, `cheerio` or `css-what`, and `npm audit` reports no vulnerabilities.

### Fixed

- Nano Banana 3 and Nano Banana 2.1 on Google (Vertex) no longer fail before the call when only `GOOGLE_API_KEY` is set: they were checked against `GOOGLE_SERVICE_ACCOUNT_JSON`, which only the Gemini Omni video models need.
- Notebook group frames along the board's top, left and right edges are no longer cut off.

### Removed

- Veo 3 and Veo 3 Fast on Kie (`kie:veo3`, `kie:veo3_fast`), which Kie retired on 2026-12-09, leave the model pickers. Books and cells that name them still open, and a new generation or estimate with one is refused with a message that names their replacement, Veo 3.1 Lite (Kie).
- Google Flow (`googleflow`, served through useapi.net) is no longer a provider. Its Nano Banana 2.1, Gemini Omni 1.2 Flash and Gemini Omni 1.1 Flash models, the image editor's Google Flow Nano Banana 2.1 Edit and the `GOOGLE_FLOW_API_KEY` setting are gone; Nano Banana 2.1 and Gemini Omni 1.2 Flash stay available from Google (Vertex) and other providers. Books and cells that name a Google Flow model still open, a new generation with one is refused as an unknown model, and a Google Flow video job that was still running is no longer polled and fails after the usual 30-minute timeout.

## [0.11.1] - 2026-12-09

### Added

- Sixteen image models from Api City 0.32.1 to 0.32.3. On fal: FLUX 3.1 Image and FLUX 3.1 Image (Fast) for text-to-image and edits, Seedream 5.5 and MAI Image 2.7 Flash text-to-image, and Kling 4.0 Long Image. On WaveSpeed: GPT Image 2 edits, Seedream 5.5 and MAI Image 2.7 Flash text-to-image, and Kling 4.0 Long Image. On Nunchux: GPT Image 2.5 Sunburst, GPT Image 2.5 Flare and GPT Image 2 (text and edits), Seedream 5.5 (text and edits) and Kling 4.0 Image (text and up to 10 references). Every new model starts at 2K or below and shows its price before a run, except the Nunchux GPT Image models and fal's MAI Image 2.7 Flash, which bill by tokens and are priced after the call like their existing siblings.
- Kling 4.0 Long Image makes one tall webpage or product page. Connected product photos (one to three) make a product page; without photos it designs a webpage, and on fal a webpage can take a Style image and a Subject image.
- The image editor offers the new GPT Image 2 (WaveSpeed and Nunchux) and GPT Image 2.5 (Nunchux) endpoints next to the existing providers of those models.
- WaveSpeed's Kling Image 4.0 image sets are not offered: every request returns 2 to 10 images, and a generation keeps one.
- Kie HappyWan Video (`kie:happywan/video`) and HappyWan Video Prime (`kie:happywan/video-prime`) from Api City 0.32.4, supporting text-to-video, first/last frames, multi-reference video (up to 50 images, 10 videos and 10 audio clips), video edit and video extend at 480P, 720P and 1080P with output and input-video cost estimates.
- Notebook `Group (AI)` (`relayout_notebook` `op: "group"`), which arranges the board in run order and writes a one-line header above each framed link group (group number, who ran it, what happened, when and why), with Undo.

### Changed

- The cell menu item Edit cell is renamed Inspect cell. It still opens the cell inspector.
- Render in the subtitle editor no longer burns in the video's saved graphics, and Render in the graphics editor no longer burns in the video's saved subtitles. The With graphics and With subtitles switches now start off each time an editor opens, so a draft left from an earlier session is not added to a render. Turn a switch on to render both in one pass.
- Updated `@apicity/*` dependencies to `^0.32.4`: fal FLUX 3 Max returns to list rates ($0.17 / $0.29 / $0.40 / $0.80 per second at 720p / 1080p / 2K / 4K), KIE `gpt-5-6-luna` pricing updates in `@apicity/cost`, and frontier boards refresh to `2026-12-08` (HeyGen Video 1 returns to image-to-video at #10).
- Replaced notebook wires with framed link groups carrying numbered badges on shared or distant cells, grouped finish chains (subtitles, graphics, edits and posts) inside their take's frame, tightened row gaps to 24 px outside header rows, and shortened the header to a 44 px breadcrumb bar.
- Notebook Auto Arrange packs multi-way link groups and merge stages contiguously under their inputs in run order.
- Thai TikTok research focuses on active and upcoming holidays and events, and nightly single-clip remakes compare MiniMax H3, Wan 3.0 and HeyGen side-by-side by default.

### Fixed

- Automatic ElevenLabs transcription failures no longer mark a finished generated video take as failed; the video stays ready and can be transcribed again.

## [0.11.0] - 2026-12-06

### Removed

- Removed the `video_goal` tool, the `/goal` command and the background jobs for planning, generating and finishing goal videos. Books cleaned by an earlier release are cleaned once more on open to remove goal data added since then.
- Removed goal creation, goal cells, goal review panels and goal progress messages from the notebook and composer. Also removed the goal tile design board and the archive guide’s instructions for resuming goal spending.
- Removed the music video editor, `/music-video`, music drafts, beat analysis and sequence rhythm settings. The fullscreen timeline still supports clip editing, waveform display and export.
- Seven MCP tools go with the music video editor and goals: `analyze_music`, `get_music_analysis`, `plan_music_video`, `commit_music_video`, `get_sequence_rhythm`, `update_sequence_rhythm` and `video_goal`, so `tools/list` drops from 213 to 206 tools. With the plan tools, cold-open tools and `timewarp_video` removed below, a client that listed 220 tools on 0.10.0 now sees 206; calls to a removed tool fail as unknown tools.
- The plan review sheet, and the four MCP tools that only fed it: `plan_sequence_export`, `plan_chat_command`, `plan_notebook_rough_cut` and `plan_sequence_sound_effects`. Gone with them are `/rough-cut`, the bare `/sfx` review (bare `/sfx` now opens its form; `/sfx` with a target still applies, generates or suggests sounds), the sequence-only chat commands `/caption`, `/move`, `/gap`, `/fit`, `/clip-audio`, `/duck`, `/insert` and `/overwrite`, the timeline-clip forms of `/delete`, `/trim`, `/reverse`, `/split` and `/crop`, and the aliases `/clip-delete`, `/clip-reverse`, `/clip-trim`, `/remove-slot`, `/unassign` and `/audio-remove`. Timeline clips are edited in the timeline editor, and an edit can still be restored from Rewind activity.

### Changed

- Opening an existing book clears retired goal cells, records, lineage, remix preferences, cached goal settings and goal analysis components, along with saved music analyses, sections and sequence rhythm settings. The cleanup runs once per book and preserves output media, files and grid positions.

- Notebooks draw as wired stages. Clean puts sources on top, each generator in a row of its own under its main input with its takes to the right, finishes under the take they finish and each post in a row below; new cells land where Clean would put them, and research day books start that way. Wires are coloured by medium, carry the prompt slot they fill (`image1`, `video1`) and stay solid on the way to a post. Each cell has one header with its role (`Trim`, `Gen video`, `Take #3`, `Post · TikTok`), a green pip on the post's route and its address; takes say what changed since the take before (the first take shows the prompt it ran with) and where they went, and the board no longer draws prompt-version tiles. `create_notebook_cell`'s `make_room` now opens a row whenever the target row is in use.
- Notebook cards use the app's green-black palette instead of slate and blue: video is cyan, posts and Run take are green like Generate. Every empty square shows its address (`@c3`), and the grid runs behind the dock and chat input, which are frosted, instead of fading out. Stock Tailwind greens, reds and cyans, blue audio clips, pink audio accents, lime playheads and white overlays across the app move onto the same palette, written down in `docs/palette.md`.
- `/export` and the timeline's Export button queue the export at once instead of opening a plan review; an invalid export comes back as the command's error. Rewrite-prompt cells and the Jobs screen's Continue, Retry and Switch model run their plans directly: edit stages are previewed first, and nothing is committed when any preview conflicts.
- Action sheets are redesigned for desktop, iPad and iPhone on one shell: a one-line header (a badge tinted by the medium the action makes, the title, the address, what Apply does, Apply and Cancel), a footer with one status slot and a cost slot, 44 px targets on touch screens, and on a phone a full-width Apply at the bottom that carries the cost. The generation, routed, splice, transcribe, notebook action, Post to X, delivery, graphics remover, graphics editor, subtitles, Edit review, split, scene-cut, speed, dub and timeline clip sheets all use it, and estimates move into the cost slot.
- Every panel docked above the chat input (the confirm sheets, the cell inspectors, Assets, chat and Actions) draws one header: kind, title, address, one status pill, the primary button and Close at the far right. Esc closes a docked panel from inside it, and the composer's separate chat bar and second close are gone. The chat log labels both sides of a turn (`YOU` and the chat model's name), and the Assets search mode reads Text, Like an image or Like a video.

### Fixed

- Timeline Export now renders video and audio when the sequence has no caption cues and burn-in is selected.
- Overlapping `restore_archive_clips` calls into the same book restore each clip once instead of twice.
- Replacing a failed research download with a substitute removes the failed rank's leftover `#N notes` cell and repacks the remaining notes below the clips, while keeping the replacement lines and table rows in the Trending summary.
- Nightly remakes check the fal key before paid analysis and stop immediately when HeyGen refuses a submission. Final provider errors release the day book for retention. Status breaks out remake analysis and generation costs, and on-demand remakes report the local spend night. `trending_research op=remake_history` checks a saved receipt for free, and `videobook doctor` shows the latest lookup result.
- Nightly remakes check that research charges leave room for both clip analysis and a 15-second take. A truncated analysis stops paid work for the night. Pending takes keep collecting through pauses, provider errors and expired work leases. Request lookup ends after two hours and collection ends after 48 hours.
- Editing a Post preserves its other cell inputs, including the creation request ID that lets a resumed remake reuse an edited draft.
- fal generations billed by fal's units now record a cost. HeyGen Video and other fal models with fixed rates showed $0 in book usage (a $0.90 HeyGen run, for example); new runs carry their submit-time estimate, and earlier runs get theirs from the stored request on the next `get_book_usage`. OpenAI `gpt-transcribe` transcriptions now record their model and cost ($0.0045 a minute).
- One malformed video row no longer drops a whole trending feed: Omkar accepts nulls in optional fields and skips only a bad row, and Endless and both TikTok Creative Center lists keep their valid rows. When Creative Center's organic list is incomplete, only confirmed organic clips fill the weekly fallback, and an unmatched Endless clip stays eligible.
- `trending_research` with `substitute_failures=true` now replaces a pick whose download fails for good with the next runner-up; the flag was accepted but ignored. A download fails for good after its third try, or at once when the post is removed or unavailable and a runner-up is left. Substitution runs on the cut's local date while the schedule is on, and the day book names each substitute and the clip it replaced. With the flag off nothing changes.
- Nightly remake trims keep the source clip's frame rate instead of re-timing it to 24 fps, and remake trims and finished takes encode at CRF 12 (slow), so the finished take keeps the generated take's detail.
- Clicking the strip above the notebook grid or the gutters beside it returns focus to the chat input, as a click on the grid does.
- Cancelling a render mid-encode no longer leaves a partial video file behind: cleanup waits for FFmpeg to exit.

- Nightly remakes reserve paid attempts across research dates, honor pause and switch-off before dispatch, and recover paid takes after slow responses and restarts. Ordinary research downloads again use their configured automatic tagging behavior.

### Added

- `VIDEOBOOK_RESEARCH_PROXY` (unset by default; an `http://host:port` proxy)
  gives a ranked research clip whose download TikTok refuses with status code
  10231 one more try through that proxy. The server first asks Cloudflare's
  trace page (`https://www.cloudflare.com/cdn-cgi/trace`) through an HTTPS
  tunnel in that proxy (`CONNECT www.cloudflare.com:443`, certificate checked,
  10 s limit for the whole check, nothing sent to port 80) and uses the proxy
  only if the answer's country is the schedule's country. A tunnel the proxy
  refuses fails the check as `the proxy refused the tunnel: HTTP <code>`. The
  extra try is the same yt-dlp request plus `--proxy`, at least 5 s after the
  direct try, stopped after 3 minutes. A delivered clip completes
  its pick and no runner-up replaces it; otherwise the download fails with the
  same `geo-blocked` text and substitution as before. Links you add, remake
  candidates, other failures and the cut itself never use the proxy. Each
  download record of a run gains `via` (`direct` or `exit`) and, when the proxy
  was considered, `exit` (`checkedAt`, `ok`, `country`, `tried`, `reason`);
  `trending_research` `op: "status"` adds `exit: { configured, address,
  lastCheck }`, and `videobook doctor` adds a `Research proxy` line. With the
  variable unset nothing changes.
- Nightly single-clip HeyGen person-swap remake on `trending_research` (off by
  default): `op: "schedule"` now accepts an opt-in `remake` block (`enabled`,
  `nightlyBudgetUsd`, validated image `character: { bookId, artifactId,
  description }`, optional `ownHandle`), and `op: "remake"` (`/trending remake`)
  runs or resumes a remake for an existing research cut under the same guards.
  After a day book's downloads settle, `trending_remake` checks up to eight
  candidates in rank order (delivered clips first, then runners-up downloaded on
  demand, skipping personless cover verdicts for free), trims clips over 15 s,
  copies the character sheet once without `describe_image`, submits at most one
  `fal:heygen/heygen-video/reference-to-video` take (`ultraquality`, `2k`,
  safety checker off, no paid retries, restart-resumable by provider request),
  renders the `<own handle> + <source handle>` credit by default, adds a shade
  and white Thai headline plate only where the clip check finds a burned-in
  title or caption at the top or bottom of the selected window, and
  stages a TikTok draft Post cell in the day book. Finishing skips automatic
  `analyze_video`, transcription, publishing and iCloud export.
  Every paid call checks recorded plus pending spend against
  `nightlyBudgetUsd`, 402/403 stops immediately, and `op: "status"` plus the day
  book's Trending summary report the remake stage, chosen clip, candidates and
  spend.
- `sourceCredit` / `sourceChain` in `server/src/graphics/credit.ts` now walks
  through generated video takes (`producerCellId` / incoming generator video
  edges and `original.source_videos`) back to the downloaded source clip so
  remixed clips automatically inherit the original creator's handle.
- `edit_video` learns a preset from a reference edit and its raw source with
  `op: "learn"` (`asset_id` is the edit, `source_id` the raw clip). It runs
  locally with no provider call. It matches every frame of the edit to the
  source on a small grey copy, skipping rows that on-screen graphics cover,
  and returns the edit's segments: output range, source range, speed, zoom
  (scale, centre, ease) and look. The segments become a style: the cold open,
  the main pass, and the repeats around one moment as beats (which part of the
  moment, speed, zoom, look). The cold-open length, head and tail trims and
  jump cuts are recorded as preferences. With `style_name` the style is saved
  in the book (`auto-edit.styles.v1`), and `get` and `render` take `style_id`
  to apply it to another clip in place of Crash replay. Crash replay is now
  written as the same beat data and renders as before.
- New video models from `@apicity/*@0.32.0`: on WaveSpeed, MAGI-2 (text, image
  and reference video), Kling 4.0 (text, image with up to 10 frames,
  reference, video edit and video extend, at 720p, 1080p or 4K with an HDR
  switch), Kling 4.0 Flash (text, image, reference and video edit) and Wan 3.0
  Prime (text, image, reference and video edit); on Nunchux, Seedance 2.5
  Flash, MiniMax H3 Fast (text and frames, and references, at the radical
  speed or radical value tier) and Kling 4.0 and Kling 4.0 Flash (text, image
  and Omni references or edits); on fal, Seedance 2.5 Flash text-to-video and
  Kling 4.0 Flash (text, image, reference and video-to-video); and on MachGen,
  the Gemini Omni 1.2 Flash upscale of a book video to 720p, 1080p or 2160p.
  Each new model starts at 1080p or lower; where 4K or 2160p is offered it can
  be chosen and shows its own estimate. A 12-second clip at the default
  estimates at, for example, $2.82 on WaveSpeed Kling 4.0, $1.13 on Kling 4.0
  Flash, $3.60 on Wan 3.0 Prime, $0.96 on MAGI-2 and $0.36 on MiniMax H3 Fast.
  The WaveSpeed spicy variants of Wan 3.0 and Wan 3.0 Prime are not offered.
- Wan 3.0 Prime on Nunchux, for text, frames and references (#1 for text and
  reference video on the 2026-11-30 boards). It starts at 1080P, and 480P and
  720P can be chosen. At $0.28 a second, a 12-second clip at the default
  estimates at $3.36; a reference video adds its seconds, up to 15. Nunchux
  takes no video edit for Wan 3.0 Prime. The other Nunchux models that
  `@apicity/cost` 0.32.0 newly prices (Wan 2.7, HappyHorse 1.0 and 1.1
  generation, Seedance 2.0 Fast and Mini) are still not offered.
- More choices on models already listed: prompt expansion on the WaveSpeed
  MiniMax H3 video edit, MP4 or MOV output on WaveSpeed Seedance 2.5, and
  1080p on Nunchux Seedance 2.0 (the default stays 720p; a 5-second 16:9 clip
  estimates at $1.89 at 1080p and $0.76 at 720p). None changes a price.

### Changed

- GPT-5.6 Sol costs are figured at OpenAI's Standard rates now that the
  promotion has ended ($5 / $0.50 / $6.25 / $30 per million input / cached
  input / cache write / output tokens, and $10 / $1 / $12.50 / $45 above
  272,000 input tokens), so recorded Sol usage costs more. A research check
  now costs about $0.0072 (was about $0.0053): about $8.60 a month at 40
  checks a day and about $26 at 120.
- MachGen Gemini Omni 1.2 Flash estimates now count each reference image
  ($0.00168) and reference-video second ($0.008688), so frame and reference
  clips cost slightly more than before.
- The model picker reads the 2026-11-30 video boards: MAGI-2 ranks #1 for
  image-to-video, Kling 4.0 enters at #6 for image-to-video and #10 for
  reference video, and MiniMax H3 moves to #7 for image-to-video.
- `@apicity/*` 0.32.3 (from 0.32.0). fal Kling 4.0 Image estimates use
  fal's rates ($0.063 per 2K image, $0.094 at 4K and $0.157 at 8K, plus
  $0.003 per reference on edits) instead of $0 with a billed-after-the-call
  warning. WaveSpeed Gemini Omni 1.1 Flash at 360p costs $0.035 a second
  (was $0.030), so a 10-second 360p clip estimates at $0.35. WaveSpeed
  Seedream 5.5 edits offer a 3k tier ($0.079 plus $0.008 per source; the
  default stays 2k), and WaveSpeed GPT Image 2.5 and 2.6 gain a Background
  setting (auto, transparent or opaque) that is sent only when chosen. No
  default request changes.
- The model picker reads the 2026-12-04 boards. Nano Banana 2.1 leaves the
  image-edit board and moves to #10 for text-to-image, so fal's hidden Nano
  Banana 2.1 Edit leaves the generation picker again (the other providers'
  Nano Banana 2.1 edits stay listed, and the image editor still offers it). Grok Imagine Image 2.0, Krea 3 edit and HeyGen Video
  image-to-video leave their boards; Kling Image 4.0 moves to #9 for
  text-to-image, Seedream 5.5 edits to #10, Wan 2.7 edits to #8, Pika H3
  Flex to #9 and Seedance 2.0 edits to #10 for video editing, and SkyReels
  V4 to #10 for image-to-video. Elo scores change too, by up to 29 points.
- Endpoints new in `@apicity/*` 0.32.1 to 0.32.3 are not offered yet: on
  fal, FLUX 3.1 Image Quality and Fast (text-to-image and edit), Seedream
  5.5 text-to-image, MAI Image 2.7 Flash text-to-image and Kling 4.0 long
  image; on Nunchux, GPT Image 2.5 Sunburst and Flare, GPT Image 2, Kling
  Image 4.0 and Seedream 5.5; on WaveSpeed, Seedream 5.5 text-to-image, MAI
  Image 2.7 Flash text-to-image, Kling Image 4.0 image sets and long pages,
  and GPT Image 2 edits.
- The lockfile resolves `ws` 8.23.1 (GHSA-37g9-w4hg-h9qr) and `minimatch`
  11.0.10 (GHSA-cf2h-pxjq-68xw).

- Research with `substitute_failures=true` keeps up to four runners-up per
  clip (4 × `top_n`, so 8 for the Thailand schedule's `top_n` 2; fewer when a
  rank would pass 63) in place of `top_n`. TikTok refuses some posts to every
  request from outside their home region, and from the hosted instance half of
  the picks were refused this way, which used up the two runners-up of a
  `top_n` 2 cut. Authentic cuts still keep only runners-up that scored at
  least 6/10, and no more than `top_n` clips are delivered.
- A TikTok download refused with status code 10231 (TikTok's page data names
  it `cross_border_violation`) now fails as
  `geo-blocked: <id>: TikTok shows this post only in its home region (status code 10231, cross_border_violation)`
  instead of `unavailable: <id>: Video not available, status code 10231`. With
  `substitute_failures=true` the research replaces such a clip at once when a
  runner-up is left, as it does for removed and unavailable posts.
- Auto-edit is now **Edit**: the `/edit` command (`/auto-edit` and
  `/edit-cold-open` still open it), the cell menu's **Edit** item, the
  `edit_video` tool (was `auto_edit`) and the chat and voice view action
  `show_edit` (was `show_auto_edit`). The sheet has a **Preset** picker that
  lists Crash replay and every preset learned in the book, and a video reopens
  on the preset it was last rendered with. `show_edit` takes `preset`, and the
  chat router is told the book's preset names, so asking for an edit "like" a
  saved preset opens the sheet on it.
- Edit sections have no length limits. A replay is no longer held to 0.8 s
  before the peak, the crash to 2 s after it, or the cold open to 1.5–5 s; each
  needs only two frames, and the cold open may now include the peak. The
  section handles on the source filmstrip drag out to the kept range. The
  beats list and the trim handles follow the chosen preset's beats.
- Each of a preset's beats has its own switch in Edit (Crash replay: Replay,
  Zoom 2nd pass, Push-in and Crash), and a selected beat or cold open has a
  **Remove** button, so the zoomed pass can go while the plain replay stays.
  `edit_video` `sections` takes `skip`, the beat ids to leave out.
- Crash replay's replays fill a cut. The body stops at the moment's end, the
  replays show the stretch just before it, and the Ending picks up as far
  after it as the replays last, so the edit keeps the clip's length. The
  replays now run from the moment's start to its end (they stopped at the
  peak). On the timeline both passes are one **Replay ×2** block. Dragging the
  body's end keeps the Ending where it is, dragging the Ending's start resizes
  the replay, and dragging the replay's start moves the Ending; a replay
  longer than what is left of the clip drops the Ending. Plans report the
  Ending's start as `anchors.resume`. Learned presets are unchanged.
- A `change_video_speed` that follows a failed one clears the earlier failure
  before it runs, as the other in-place edits do.
- Idle books open lazily on first access, queue runners start only for books with pending work or new jobs, and quiet book runners stop automatically so large libraries start quickly without per-book idle timers.

### Removed

- The cold-open review (`/edit-cold-open`, the **Edit cold open** menu item,
  and the `prepare_cold_open` and `edit_cold_open` tools); Edit's Cold open
  section replaces it.
- `/timewarp` and the `timewarp_video` tool.

### Security

- Dependencies move to patched releases: `videobook-engine` 5.9.4, whose book
  archives now use `tar` 8.0.5 (fixing 18 `tar` advisories, 17 of them high;
  archives exported before the update still import), `cross-spawn` 7.1.2 and
  `terser` 5.51.4. `npm audit` reports no vulnerabilities.

## [0.10.0] - 2026-11-30

### Added

- Twenty-one bundled CC0 (public domain) sound effects for `/sfx`,
  `apply_builtin_sfx`, `/zoom` and browser preview, shipped under
  `server/src/sound-effects/recordings/` (524 KB total, 48 kHz stereo MP3):
  cartoon comedy (`boing`, `cartoon_laugh`, `fart`, `clown_horn`,
  `slide_whistle`, `sparkle`, `bonk`), TikTok punchlines and transitions
  (`cinematic_whoosh`, `boom`, `record_scratch`, `sad_trombone`, `rimshot`),
  vocal and meme reactions (`wtf`, `bruh`, `gasp`, `airhorn`, `bleep`), and
  cartoon foley and UI accents (`cartoon_footsteps`, `slip`, `camera_shutter`,
  `cash_register`). Existing synthesized sounds and `shutdown`
  (`windows_shutdown.mp3`) are unchanged.
- A cell's **⋯** menu has **Move to slot**, so a cell moves without being
  dragged, which phones no longer allow. A bar at the top of the notebook reads
  `Moving @b2 · Tap a destination slot` and marks every square the cell can
  move to. You can scroll anywhere first. Tap an empty square to move the cell
  there, or tap another cell to swap the two. **Cancel**, Escape or tapping the
  moving cell again stops without a change. A timeline still moves only into
  an empty row. On touch screens the **⋯** button is now at least 32 px on
  screen and visible without a hover.
- TikTok research schedules support `ranking=authentic` to screen new clips
  and check their fit to a brief with a vision model. Each cut reuses cached
  verdicts and records usage for up to `criteria.judgeLimit` new checks on the
  control book (default 40). A zero limit, missing OpenAI key, or lack of usable
  verdicts selects ranking by earned engagement. `trending_research op=status`
  shows the effective criteria, judge availability and limit.
- An authentic-ranked research day book shows a funnel line (clips seen,
  dropped by reason, checked, and fit to the brief) and Score, Shares and Why
  columns, and each clip's notes give its verdict, score and engagement rates.
  When the AI check did not run, the day book says the clips were ranked on
  numbers.
- With `OMKAR_API_KEY` set, new TikTok research schedules also sample the
  `comedy`, `daily-life`, `animals` and `cars` Explore feeds after the country
  trending feed. Choose others with `options.categories` on the `omkar`
  source. A feed that fails no longer costs the clips the other feeds found,
  and source health names failed feeds and unknown categories. The defaults
  use 620 of the free plan's 1,000 requests a month.
- Leave out a storyboard frame that neither clean-up model will clean (or that
  did not run) so it stops blocking the rest of the short. The Storyboard tab
  shows **Leave this frame out** on an uncleaned failed or not-run frame and
  **Put this frame back** on a left-out frame; the last remaining frame stays
  in the short, estimates drop left-out frames, and if frame 1 is left out the
  first remaining clean frame becomes the Frame step's reference. Over MCP and
  CLI, `video_goal` adds `omit_storyboard_frame` and `restore_storyboard_frame`.
- The Post review has a Copy caption button under the caption, which copies
  the caption with its tags, and a Download clip button under the clip, which
  downloads the clip and caption.txt without changing where Save sends it.
- With `@apicity/*@0.31.2`, fal Seedance 2.5 (text, image and reference video,
  and draft completion) and fal Kling 4 (text, image and reference video, and
  video edits) offer 4K. 4K is not the default: both keep 1080p, so a default
  12-second clip still estimates at about $13.70 on Seedance 2.5 and $2.82 on
  Kling 4 (about $22.08 and $6.59 at 4K). Kling 4 also has an HDR switch, off
  by default, for 1080p and 4K ($3.38 and $7.52 for 12 seconds); HDR at 720p
  is refused before a run.
- More choices on models already listed: fal FLUX 3 1.5K ($0.07 per image),
  KIE Seedream 5.5 3K ($0.071 per image, plus $0.0072 per source image for
  edits, which need a fixed aspect ratio), up to 15 images per fal Seedream 5
  Lite generation (estimated as an upper bound), fal Seedream 5 Flash
  `auto_1.5K`, fal Ideogram 4.5 `auto` size (`provider_auto` for edits), fal
  Nano Banana Pro 4:1, 1:4, 8:1 and 1:8, fal Grok Imagine Image `auto` aspect,
  fal Grok Imagine Video 1.5 21:9 and 5:2, fal Kling 4 4:3 and 3:4, the fal
  Kling 3 Pro `intelligent` shot type, and 2,000-character prompts for fal Wan
  2.7 image edits. Image defaults stay at 2K or below.

### Changed

- New TikTok research schedules default to `authentic` ranking. Existing schedules
  keep their ranking until you change it with `trending_research op=schedule`.
- High-quality fal Ideogram 4.5 images now estimate at $0.10 each (was $0.22);
  high-quality edits stay $0.22. A fal Kling 4 video edit is now priced from
  the source video's length, and fal FLUX 3 images from fal's published
  per-image rates.
- The Post review (`/post`, Save to iPhone, Download) shows the clip, the copy
  and the delivery as numbered panels side by side, and fits a 1288×625
  window. A Platform › Caption › Deliver › Link tracker replaces the shortcut
  hints beside the title. Once the Post is delivered, the published-link form
  becomes the next step under the caption. On phones the panels stack in one
  column.
- A download or an image or video generation puts a placeholder cell on the
  notebook at once, in the slot the result will land in, with the usual
  DOWNLOADING or QUEUED clock. It goes away when the real cell arrives or the
  request fails.
- On phones (720 px wide and narrower) the top bar is two slim rows instead of
  three: home, book name, Jobs, Settings and the cost over the canvas
  controls. The usage pill shows only the cost, and the Image and Video
  quick-add buttons are hidden; both are still in Add cell. Wider screens are
  unchanged.

### Fixed

- Rendered copies from `video_graphics`, `caption_video`, `edit_video` and
  `remove_video_graphics` now appear in the active or sole notebook containing
  the source when `notebook_id` is omitted. If the destination is missing or
  ambiguous, the completed render returns the saved asset and a placement warning.

- fal Seedance 2.5 Flash reference-to-video no longer offers the unpriced
  `auto` task; it offers `reference`, `editing`, and `extension`, matching the
  standard and US endpoints, and refuses `auto` before a run.
- New HeyGen dubs made with captions off no longer include a partial subtitle
  track when you play or download the original MP4.
- On phones and other touch screens, a one-finger swipe anywhere on the
  notebook scrolls it sideways, up and down, and diagonally. A swipe no longer
  moves a cell, draws a selection box or picks up an `@a1` reference. Tapping a
  cell still selects it. The last column and its outgoing link badge now scroll
  fully into view. With a mouse, a cell moves only after a 6px drag.

## [0.9.0] - 2026-11-26

### Added

- Dub a notebook video into up to five languages from its cell. Choose Speed or
  Precision, set lip sync and speaker count, and review the estimated total.
- The `/dub` review fits on one screen. Pick up to five of the 178 HeyGen
  languages from a searchable dropdown, see the price of each, switch Speed or
  Precision and lip sync, and run it with "Dub into N languages" beside the
  total. Typed languages such as `thai, spanish (mexico)` resolve the same way
  the server does, and unknown ones are flagged before you run.
- Seedance 2.5 Flash on fal, WaveSpeed and MachGen, WaveSpeed MAI Image 2.7
  generation and edits, MAI Image 2.7 Flash edits, and SkyReels V4 reference
  video. The pickers use the November 25 frontier boards, including Hyperflow
  H3 at rank 4 for reference-to-video.
- With `@apicity/*@0.31.1`, fal FLUX 3 Max offers 2K and 4K at the promotional
  rates through December 7. MachGen Seedance 2.5 offers 2160p and prices
  reference video at its input-video rate. All three fal HeyGen Video modes
  support 30 seconds, and fal Wan 3.0 and Prime accept 20,000-character prompts.

- Adopted `@apicity/*@0.30.0`, adding three new direct media providers and new
  endpoints across existing providers:
  - **OpenAI** (`OPENAI_API_KEY`): GPT Image 2.6 Sunburst and Flare, GPT Image
    2.5 Sunburst and Flare, and GPT Image 2 for synchronous text-to-image and
    multipart edits of up to 16 book images plus Mask and Markup slots.
  - **Google Vertex** (`GOOGLE_API_KEY` for Nano Banana 2.1;
    `GOOGLE_SERVICE_ACCOUNT_JSON` with `GOOGLE_CLOUD_PROJECT` or service-account
    `project_id` for Gemini Omni): Nano Banana 2.1 images plus Gemini Omni 1.2
    Flash and 1.1 Flash Preview videos with inline book media.
  - **Google Flow** (`GOOGLE_FLOW_API_KEY`): Nano Banana 2.1 images plus async
    Gemini Omni 1.2 Flash and 1.1 Flash videos with asset upload and job polling.
  - **Alibaba** (`DASHSCOPE_API_KEY`): Wan 3.0, Wan 3.0 Prime, and HappyHorse
    1.0 Video Edit via DashScope International async video synthesis.
  - **fal & WaveSpeed**: Kling 4.0 Image text-to-image and edits on both fal
    and WaveSpeed, fal Seedream 5.5 Edit, and WaveSpeed GPT Image 2.5 Sunburst
    and Flare edits.
  - **KIE**: Kling 4.0 reference-to-video and keyframe-to-video now expose `4k`,
    `dynamic_range` (`sdr`/`hdr`), and `4:3`/`3:4` aspect ratios while keeping
    the default resolution pinned to `1080p`.
  - **Fullscreen image editor**: Added OpenAI GPT Image 2.6/2.5/2, WaveSpeed GPT
    Image 2.5 Sunburst and Flare, Google Nano Banana 2.1, and Google Flow Nano
    Banana 2.1 edit providers.
- Subject analysis now finds exact edit masks for uploaded photos and images
  from any model. Select a matched subject to edit it using its mask.
  Analyzing again refreshes a previously cached subject map.
- `/auto-edit @a1`, also **Auto-edit** in a video cell's menu and "auto edit
  @a1" in chat or voice, turns one clip into a short built around its best
  moment: a cold open, then the clip, with the moment replayed wide, punched
  in, pushed in and once more at half speed under a colour-cycling crash look
  with the sound pitched down. The sheet plays the planned edit on the source
  before anything is rendered, beside a timeline that draws each segment of
  the edit above the part of the clip it comes from. Select a clip to trim it on the source
  filmstrip. Drag either handle, enter a Start or End time, or set either edge
  at the playhead. Shared edges list the other clips they affect. **All timing
  markers** opens the body, hook and moment controls. Click the paused picture
  to say where the subject is, or press **Find the moment**, the one paid step, which asks the
  OpenAI model after showing its estimate. Stretches the analysis cuts stay
  inside one Body block, each listed so it can be put back. Cold open,
  Replays, Push-in, Crash and Sounds each switch off, and each says how much
  it adds. **Render** makes
  the edit locally with one FFmpeg encode into a new cell under the source,
  and rendering the same video again adds a version to that cell. Over MCP
  this is the `auto_edit` tool (`get`, `analyze`, `render`), which also
  renders an explicit segment plan.
- **Translated lines** in the subtitle editor (`/subs @a1`) put one or two
  translations under each phrase, such as Thai karaoke with English below.
  The lines carry no highlighting or word motion; each has its own language,
  color and size, appears and disappears with its phrase, and moves with it
  when the subtitles are dragged or step around a face. **Translate** sends
  every phrase to OpenAI in one request, so each line is translated with the
  whole video as context. Lines are kept by the phrase's text, so correcting
  a word, splitting or joining phrases only translates the lines that changed.
  A line can be written by hand in the transcript, and ↺ goes back to the
  machine translation. Render translates missing lines first, and SRT and VTT
  downloads carry every language of a cue. Over MCP, `caption_video` takes
  the `set_translations` and `set_phrase_translation` edits, `prepare`
  translates the lines (`force: ["lines"]` translates them all again), `get`
  reports each language's missing lines, and `render` refuses while any are
  missing.
- Two built-in sounds for `/sfx`, `apply_builtin_sfx`, `/zoom` and auto-edit:
  `shutdown`, the Windows shutdown chime, which ships as a recording
  rather than being synthesized like the others and plays under the
  auto-edit crash, and `error`, two short low tones.

- The **Made with** card of a generated image or video lists the inputs its
  run sent under **Inputs**: each slot, such as `@firstframe` or `@image1`,
  with a thumbnail and the cell it came from, as in `@image1 from @c1`.
  Clicking one selects that cell. The list comes from the recorded request,
  so it stays right after the generator's inputs are rewired, and an input
  whose cell is gone reads "not on the grid". Over MCP,
  `list_cell_generations` attempts carry `inputs` (`slot`, `kind`,
  `artifactId`, `sourceCellId`, `thumbnailUrl`).
- **Extend video** on a KIE Gemini Omni 1.2 Flash cell, or on an extend of
  one, adds a Gemini Omni 1.2 Flash Extend cell with the source's KIE task id
  already filled in, priced at the source's resolution. An Omni cell with no
  KIE task is extended by a model that takes its video instead. KIE extends
  only 360p or 720p videos of at most 15 s, so a 1080p, 4k or longer source,
  or one still generating, is refused in the preview, the estimate and the
  run before anything is sent to KIE.
- In the fullscreen video viewer, press **C** or choose **Crop** to frame a
  16:9, 9:16 or square crop on the paused picture. Drag the box or a corner,
  or use the arrow keys and `+`/`-`. Enter saves a new version of the video
  in the same cell and opens it in the viewer. Escape cancels.
- The fullscreen image editor adds WaveSpeed, MachGen and Nunchux for Nano
  Banana 2.1 and GPT Image 2.6 Sunburst and Flare. MachGen also edits with
  Nano Banana 2, GPT Image 2 and GPT Image 2.5 Sunburst and Flare. Pass the
  provider-prefixed model id to `edit_image_subjects` for these edits.
- In the graphics editor, choose a book image as the default logo and set its
  corner, size and opacity (`video_graphics set_logo`, stored in
  `graphics.logo.v1`). Videos without saved graphics start with that logo.
  Applying a template keeps the video's logo, and saving a template leaves
  the logo out so it can be reused on another video.
- Add a **Box** layer to cover burned-in text anywhere in the picture. Drag
  its edges or corners to fit, then set its colour, opacity and corner
  rounding. Over MCP, `video_graphics` accepts a `box` layer and the
  `set_box` edit.
- An explicit `auto_edit` plan can set frame ranges, speed and audio for
  each segment, zoom between two points and apply `crash`, `invert` or
  `rgb_split`. Retrying the same render with its `request_id` reuses its
  output. Analysis reuses the result for the same video and transcript
  unless `force: true` is passed.
- Dub a video into up to five other languages with HeyGen Translate: type
  `/dub @a1 thai, japanese` (or `/translate-video`), or ask in chat, such as
  "dub @a1 into Thai" or "make a Japanese version of @b2". End the command
  with `precision` for better lip sync or `voice-only` to leave the lips as
  they are. The review shows the languages, quality, lip sync and price
  before anything is spent, and each language becomes a new video beside the
  source, which stays unchanged. Asking to translate subtitles or captions
  still translates the subtitles.
- Over MCP and the CLI (`videobook run dub_video`), `dub_video` dubs a book
  video into one to five HeyGen Translate languages with `speed` or
  `precision` quality, optional lip sync, speaker count and dynamic duration,
  creating a new auto-transcribed video beside the untouched source.
  `estimate_cost` quotes a `dub_video` call before it runs from the source
  length, language count and tier.

### Changed

- A generated image or video tile names the provider and model that made it
  in a chip on its preview, such as `Kie bytedance/seedance-2-5`, instead of
  in its footer, where the model was usually cut off. While it generates or
  after it fails, the line under its status names them the same way. The
  model no longer repeats the provider, as in `kie · kie:minimax-h3/refer…`.
- The notebook now puts that provider and compact model id on the take's top
  edge beside its generator's address, replacing the chip on the picture and
  the provider line under the clock. An extracted frame shows the time it
  came from. Hover over a shortened model id for the full name. Generator
  headers show the mode, such as **GEN VIDEO · I2V**. Progress, failures
  and the running take count sit below the prompt.
- The footer address replaces the drag grip. Hover over an address such as
  `@b2` for the drag hint, then drop it into an input or a post's empty clip
  slot. A closed hand lifts the address and a dashed line leads back to
  the source. Drag the tile itself to move it.
- Notebook tiles share a footer for the address, facts, status and menu.
  Media versions are counted there, and a ready tile has no check mark.
  Working tiles glow green (cyan for images), missing prompts are marked
  in amber, and Analyze keeps its prompt visible above progress or errors.
  Posts show the clip beside the caption, upload progress and the platform's
  error if posting fails. Portrait previews fill their side bars with a
  blurred copy of the picture.
- **Clean** (`relayout_notebook`) replaces the media-type lanes with rounds.
  Each generator has its inputs on the left and a column of takes for each
  prompt, in run order. The generator heads its current column. Earlier
  columns show what changed in the prompt, and takes carry their prompt
  version. New cells follow the same layout, with renders and posts to the
  right of their take. Unlinked cells follow the rounds, then Timeline rows.
  Goal notebooks keep their goal layout.
- Choose Wan 3.0 Prime, H3 Max Turbo, LTX 2.5 Fast or Pro, FLUX 3 Draft
  and MiniMax H3 LoRA under **Model**. **Provider** lists each provider
  once per variant, such as fal's US endpoint. In the cell editor and chat
  generation review, **Type** lists that provider's compatible operations,
  including ones served by a different endpoint.
- When a video request omits the resolution, Videobook uses the highest the
  model offers. The default rises from 1080p to 4K for fal FLUX 3 Max
  text-to-video, image-to-video and keyframes-to-video, and from 1080p to
  2160p for MachGen Seedance 2.5. An explicit resolution still takes
  precedence. Choose 1080p to keep the earlier price.
- Opening the graphics editor hides the chat log and gives the editor the
  full width of the dock, with the preview beside the controls and the
  layer timeline below. Templates show thumbnails. Use the text controls
  to add a headline, second line or credit to a template that lacks one.
- A text layer's **Text** and **Block** tabs both show its background colour
  and opacity. Set opacity to 0% to clear the background or 100% to cover
  text behind it. Picking a colour while the background is off turns it on
  at 100%.
- In narrow or short windows, composer **Actions** rows keep the selected
  command in view. A short description sits below the command in a narrow
  window and beside it in a short, wide one. Search matches the full text.

### Removed

- Removed `machgen:MiniMax-H3-Omni`, retired upstream in `@apicity/machgen@0.30.0`.
- Generation **Provider** menus no longer show prices beside provider names.
- The pre-release built-in sound id `power_down` was renamed to `shutdown`.

### Fixed

- A cold open whose highlight comes late in a clip no longer keeps the clip
  in memory up to that point while it renders. On a 30 s 1080x1920 clip with
  the highlight at 20 s, peak memory went from about 1.7 GB to 860 MB.
- When auto-edit analysis picks a cold open, the body now starts again at
  the beginning of the clip. Drag **Body start** to choose a different cut.
- A successful download retry, or choosing a file to recover a failed
  download, clears the error on the asset and its notebook tile.
- Selecting a tile keeps it centred above the preview when the dock changes
  size during the scroll.
- The model and provider menus in the fullscreen image editor fit inside the
  controls even in a narrow window.
- Tile font weights now apply only inside notebook tiles, preserving the
  lettering in action sheets, settings and sequence-preview captions.

## [0.8.3] - 2026-11-20

### Added

- KIE models: Kling 4.0 Image for text-to-image and edits of up to 10 images,
  GPT Image 2.6 Economy for text-to-image and edits at a flat price, Grok
  Imagine Image 2.0 Edit for edits of 1-5 images, Seedance 2.5 Flash at 480p
  or 720p for text, frames and references, LTX 2.5 Fast and Pro for text and
  image to video, LTX 2.5 Fast audio-to-video that follows a connected audio
  clip, and Gemini Omni 1.2 Flash Extend, which adds 3-10 s to a 360p or 720p
  Gemini Omni 1.2 Flash video KIE made in this book (pass its task id) and is
  priced at that video's resolution.
- fal MAI Image 2.7 for text-to-image, and MAI Image 2.7 and MAI Image 2.7
  Flash edits of up to 5 images. fal bills them by tokens, so their cost is
  known once they run.
- MachGen Gemini Omni 1.2 Flash for text, first and last frames and
  references of up to 6 images and 3 videos, which it can edit or extend;
  Seedream 5.5 for text-to-image and edits of up to 10 images; and Hyperflow
  H3 and Pika H3 Flex, which run through MiniMax H3 Turbo.
- WaveSpeed SkyReels V4 image-to-video with a first frame, an optional last
  frame and up to six keyframes between them.
- Nunchux GPT Image 2.6 Sunburst and Flare for text-to-image and edits of up
  to 16 images plus a Mask or Markup image. Book images are sent inline, and
  each run is priced from the tokens Nunchux reports.
- Each book remembers the provider you choose for a model. When you pick that
  model again in the cell editor, the chat generation review, the Actions
  sheet or the fullscreen image editor, that provider is selected while it is
  configured and can take the inputs; changing only the model saves nothing.
  The choices are kept in the book setting `generation-provider-memory`,
  notebook payloads carry them as `generation_provider_memory`, and the new
  `remember_generation_provider` (`family_id`, `provider`) saves one.
- The fullscreen image editor adds GPT Image 2.6 Sunburst and Flare edits on
  KIE and fal, and a second provider for Nano Banana 2.1 and GPT Image 2 (fal)
  and Nano Banana Pro (KIE). `edit_image_subjects` accepts their model ids;
  the existing ids, the default model and saved edit cells are unchanged.
- A generated image or video's inspector replaces the "From @b4" link with a
  **Made with** card that still links to the generator. It shows the
  provider, model and date of the run that made the output on screen, its
  prompt as written, with chips for inputs such as `@image1`, and as sent,
  how long it took and what it cost. With no recorded run, or when the runs
  cannot be read, it says so and shows the generator's current settings. The
  prompt there and in a running generation's details has a copy button.
- Under that card, **Takes from @b4** lists every run of the generator,
  newest first, with its output's address and thumbnail, model, status and
  cost (billed, or the quote while it runs), and the generator's total billed
  and pending. The take on screen is marked and clicking another selects its
  output; a take whose output cell was deleted stays listed. Over MCP,
  `list_cell_generations` attempts carry `outputCellId`, and `get_book_usage`
  with `scope.cell_id` adds the cell's totals per run in `runs`.

### Changed

- Every `@apicity` package moves to 0.29.0. Model ranks follow the 2026-11-19
  leaderboards.
- KIE Seedance 2.5 offers a 4k tier and keeps 1080p as its default. KIE Grok
  Imagine image-to-image takes up to 5 images, and KIE GPT Image 2 edits,
  Seedream 5 Lite and Grok Upscale gain the background, output format and
  resolution options KIE added.
- MachGen GPT Image 2.6 qualities now come from MachGen's published model
  surfaces. No value Videobook offered was withdrawn: MachGen refuses xhigh
  and max on GPT Image 2, which Videobook never sent.
- Image and video generation pick a **Model** and a **Provider** in two
  selects: in the cell editor, the chat generation review, the generate image
  and video forms of the Actions sheet and the fullscreen image editor.
  **Model** lists each model once with its leaderboard rank and Elo, however
  many providers offer it, and folds variants such as Seedance 2.0 US or H3
  Max Turbo into their model. **Provider** lists who offers the chosen model,
  with the variant and price, marks one that is not configured or cannot take
  the inputs, and is disabled when there is only one. Changing the model
  keeps the provider when it offers the new model, and every option the
  single list offered can still be chosen. `list_generation_models` and
  `list_notebook_actions` rows gain `family` and `variant`, and
  `list_image_edit_models` rows gain `family`, `variant` and `frontier`.
- A new GEN IMAGE or GEN VIDEO cell starts on the model, and so the provider,
  of the last image or video generated in this book, in any notebook and
  after a restart, instead of the default model. That covers the add menu,
  dragging to create, the canvas **Generate image** and **Generate video**
  items, `create_notebook_cell` without a model and chat generations. Runs
  from the cell editor, reruns, chat and slash commands set it; goal and
  chain steps, extend, upscale, lip sync, motion control, layering and
  fullscreen image edits do not. A remembered model that is hidden, retired,
  not configured or unable to take the cell's inputs falls back to another
  endpoint of the same model on the same provider, then to the default. An
  explicit model always wins. It is kept in the book setting
  `generation-model-memory`, and notebook payloads such as `get_notebook`
  carry it as `generation_model_memory`.

### Fixed

- Exact subject edits work again. KIE moved the Grok Imagine Image 2.0 edit
  of selected subjects to a new segment-edit model and refused the old
  request, so every exact edit failed. Edits now use segment-edit with the
  same subject indexes, and an edit already waiting on KIE resumes.
- New tiles stay in view. A download, a generation's output or another tile
  you create scrolls into view between the top of the canvas and the
  composer's open panel, which then closes unless a voice conversation is
  live. A successful composer command used to scroll to the bottom of the
  notebook, so a download landing at @a1 in a new book left row a out of
  view, and a generation's output was shown only when its source tile was
  selected. Tiles created by other clients leave the scroll alone.

## [0.8.2] - 2026-11-19

### Fixed

- A job writing an asset's media files keeps the asset until it finishes: the
  asset no longer shows as ready after the first file, and a retry cannot start
  on it mid-work. Installs are smaller, as the storage engine no longer depends
  on node-gyp.

## [0.8.1] - 2026-11-19

### Added

- WaveSpeed image models: GPT Image 2.6 Sunburst and Flare for text-to-image
  and edits, GPT Image 2.5 Sunburst and Flare and GPT Image 2 for
  text-to-image, Nano Banana 2.1 for text-to-image and edits of up to 14
  images, Grok Imagine Image 2.0 for text-to-image, and Seedream 5.5 edits of
  up to 10 images. GPT Image 2.6 edits take up to 16 images plus a Mask or a
  Markup image, not both, and return PNG, JPEG or WebP. Each is priced before
  it runs and recorded as image usage.
- WaveSpeed video models: Gemini Omni 1.2 Flash text-to-video, references (up
  to 10 images and 3 videos) and video edit, SkyReels V4 text-to-video, P-Video
  2 Pro with a first and optional last frame, and HeyGen Video 1.0
  image-to-video. A Gemini Omni 1.2 edit follows its source video's length and
  is priced on it. SkyReels V4 refuses sound in fast mode before creating work.
- MachGen GPT Image 2.6 Sunburst and Flare for text-to-image and edits of up to
  16 images, with a quality from low to max (default high) that sets the price.
- Nunchux as a new provider, with its key `NUNCHUX_API_KEY` in Settings. It
  brings Nano Banana 2.1 for text-to-image and edits of up to 14 book images,
  Wan 3.0 for text, frames and references, Wan 2.7 and HappyHorse 1.0 video
  edits, Seedance 2.5 and 2.0 for text, frames and references, and MiniMax H3
  for text, frames and references. Each is priced before it runs, including a
  Seedance first frame from the book, and appears in the pickers with its
  leaderboard rank. A Nano Banana edit takes images from the book, not URLs.
  Nunchux's other model ids have no published price yet and are not offered.
- `/goal` starts every new short with an initial analysis before anything is
  generated. It reads the source video's scenes and sampled frames, applies
  this book's saved goal defaults unless the brief says otherwise, picks a
  frame where the action happens (`@a1 at 3s` still pins one), and saves a
  recipe: keep the source shots, regenerate the video or make one continuous
  take; add the character or replace someone; when the action starts and ends;
  source graphics, sound, branding, estimates and open questions. The Recipe
  step shows it with choices you can change. **Use these defaults for this
  book** saves them for later goals without starting a paid run, and **Refresh
  analysis** runs it again. Over MCP, `video_goal` gains `analyze` and
  `save_defaults`, and the plan holds the recipe in `analysis`.
- A remix goal can remove the source video's burned-in graphics before it
  generates anything. The Recipe step proposes removal regions; review them and
  run them locally with LaMa or fast fill, or reuse an earlier cleaned copy
  made with the same regions and method. Physical signs and printing stay.
  Once you have watched the prepared video and confirmed it with **Use reviewed
  source**, both the image and the video references come from it, and a later
  goal reuses a matching reviewed copy. `video_goal` gains `prepare` and
  `review_source`.
- A remix that keeps the source's shots generates only the interval that
  changes. On the Video step, drag the window of the generated take until it
  holds the whole action and payoff, then **Use this window**; Finish puts that
  window back between the kept source frames, at the source's frame rate.
  `video_goal` gains `review_action` with `start_seconds`.
- A remix goal takes several character images: drag notebook images or image
  files onto Character references, up to 12, and give each one its role in the
  replacement prompt with `@image1`, `@image2` and so on. `video_goal` `update`
  saves their order in `sourceImages`.
- A goal keeps every take of its steps, from approvals, manual reruns and
  related goals, with the prompt, references, model, outcome and cost behind
  each. The takes button in the panel's header lists them, and **Use reviewed
  take** (`video_goal` `adopt`) selects one, also from a cancelled goal; a
  manual rerun never changes the selection by itself. Approving an image step
  reuses an earlier reviewed image with the same prompt, settings and inputs
  instead of paying for it again.
- New goals check each selected frame, clip and final render locally when it is
  ready: that it decodes, that its inputs are current, its duration and frames,
  and the final assembly and sound. **Review against brief** is an optional
  paid review of identity, added overlays, action and reveal timing on sampled
  frames. Its full image-input price is unknown, so it runs only when you ask,
  and unchanged media reuse the saved result. These checks replace **Check for
  AI tells** on new goals; goals saved earlier keep it. `video_goal` gains
  `check_output`, with `semantic` for the paid review.
- Automatic continuation for a reviewed goal: turn on **Offer automatic
  continuation for this recipe**, set a USD allowance and click **Run reviewed
  recipe**. This approves the saved recipe and the selected images, then runs
  the remaining steps with their checks, assembly, sound and branding up to a
  final preview; it never posts. It stops for new images, source and action
  reviews, failed or unverified checks, changed inputs, unknown or lower-bound
  prices (an H3 Max video still needs a manual approval), account errors and an
  allowance too small for the next step. **Pause automatic continuation** stops
  further submissions, and spend, reservations and the remaining allowance
  survive reloads. The allowance is checked against estimates, not a provider
  billing cap. Importing a book pauses such a goal: it spends again only after
  `auto_continue` in the new library, not when the book's schedules resume.
  `video_goal` gains `auto_continue` and `pause_auto`.
- A failed video download can be recovered in its own cell. Select the cell to
  see why it failed, then **Retry download**, or **Choose video file** to
  import a saved copy into the same cell; a TikTok post that needs sign-in also
  offers **Open TikTok post**. Set `VIDEOBOOK_YTDLP_CHROME_PROFILE` to a
  dedicated Chrome profile signed in to TikTok to get **Retry with Chrome**
  (`retry_job` `use_chrome_profile`), and add
  `VIDEOBOOK_YTDLP_CHROME_ON_LOGIN=1` to have a TikTok link you add try that
  profile once by itself when TikTok asks for sign-in.

### Changed

- Every @apicity package moves to 0.28.1.
- The model pickers use the 2026-11-16 leaderboards. The new WaveSpeed and
  MachGen models carry their ranks; Nano Banana 2 leaves the text-to-image
  board, so fal's hidden Nano Banana 2 leaves the picker again, and Kie
  Seedream 5.5 text-to-image and Runway Aleph 2 lose their ranks.
- fal MiniMax H3 Max and H3 Max Turbo estimates use the card's list rates, so
  they rise: a 12-second 1080P H3 Max clip now estimates $1.92 instead of
  $1.344.
- The GPT Image 2.6 prompting guide covers its WaveSpeed and MachGen controls.
- The goal panel shows one next step at a time. A step strip (Recipe, the
  stages, Finish) gives each step a thumbnail and its status in words, and a
  NEXT bar says what to do next, why it is blocked and what it costs, and holds
  the only primary button. The panel opens on that step and follows the goal as
  it moves on. Stop, Retry and Save sit in the bar, the takes and a ⋯ menu
  (Discard goal, Dismiss) in the header, and image steps show before and after
  with Revise and New take priced beside them.
- In a new remix goal the Twist step becomes Action setup: its image edit sets
  up the people and props for the action the brief asks for, instead of adding
  one funny visual change.
- A goal finishes with the sound and branding saved in its recipe. A remix
  keeps its original audio on the source's timeline, trimmed or padded with
  silence to the final length, and mutes generated sound unless **Generated
  sound** or **Mix original and generated** is chosen. The saved branding keeps
  its template or starter, handle, image layers, placement and timing, and
  **Use current book branding** adopts a look saved later. `video_goal` gains
  `refresh_finish` for that, and with `audio_artifact_id` and
  `audio_start_seconds` it picks another soundtrack. A sound or branding change
  reruns only Finish, and a failed finish keeps its working copy so it can be
  retried without making the video again. Goals saved earlier keep their
  settings until they are edited or analyzed again.
- Notebook cells are 240x200, and their rows resize so four fit in the window.
  The from/to pills are gone: a cell's inputs hang off its top edge as a badge
  with one segment per source, the slot it fills (I1, V1, FF) or, for a
  producer link, the source's family icon, and its outputs hang off the
  bottom-right corner, naming up to two targets. Media tiles keep the picture
  clear and put the address, metadata and menu in a footer strip that drops
  whole items when it is narrow, with audio badges whole beside the duration;
  the producer chip leaves the media rail.
- On a desktop 1200px or wider, the graphics editor's chat log sits beside the
  sheet and the preview fills the middle column. Text, look, frame, layers and
  the selected layer's settings share one scrolling column on the right, Guides
  and Snap sit under the preview, and selecting a layer scrolls its settings
  into view.
- Local graphics removal runs in its own process instead of inside the server,
  and the remover shows how many frames are done; `remove_video_graphics`
  `status` returns `progress`.
- fal MiniMax H3 Max reference-to-video measures each video reference before it
  creates work and refuses one outside 2-15 seconds, or more than 15 seconds
  together, so a video reference must be in the book, not a URL.
- A fal upload refused for authorization, an insufficient balance or a blocked
  account fails with that error instead of moving on to the free upload hosts.

### Fixed

- One book whose catalog cannot open, such as a book moved under another
  book's directory, no longer stops the server from starting. The other books
  open, a duplicate name fails only the later book, `/healthz` lists each
  unavailable book with its directory and cause, and `videobook doctor` warns
  about them. After repairing a directory, run `reopen_books`
  (`/reopen-books`) to rescan the library and open it.
- With B2 configured, each book keeps its media under
  `<VIDEOBOOK_OBJECT_PREFIX>/books/<bookId>/`, so Forget in one book no longer
  removes a file another book's backup still counts as published. A book
  backed up earlier still reads the shared prefix, and its next `storage_sync`
  copies each object into its own; `storage_status` reports `pending` until
  then, and `incomplete` with `missingObjects` when the bytes exist nowhere.
  Forget deletes a shared copy only after every other book holding the same
  bytes has its own.
- Forget erases every stored file of the asset, listed from the catalog
  including older originals from its revisions; a missing thumbnail no longer
  leaves the files in place while Forget reports success. A file it cannot
  erase stays listed: `delete_asset` `forget` returns status `incomplete` with
  `pending_objects` and the error, the app shows that as an error and offers to
  try again, and repeating the call with the same `asset_id` finishes it.
- Several crops or pads started at once in one book no longer stall until they
  time out: a crop derives its image variants, and a pad reprocesses its video,
  inside its own job, so each needs one worker.
- Opening another video's graphics no longer drops an edit made just before
  the switch. A save that fails or conflicts when you switch or close is kept,
  and reopening that video restores it with Retry, Reload and Keep my version.
- Chat text for the video already open in the graphics editor lands as one
  undoable edit instead of reloading the editor and dropping unsaved changes.
- A watermark burned from a saved template draws the template's image layers,
  such as a logo, instead of leaving them out.
- Downloading a finished generation from its provider retries a network error,
  an attempt longer than two minutes, a 408, 429 or 5xx response, or an empty
  file up to two more times.
- A generation that fails because fal's file storage refused an upload shows
  fal's reason after the status code, in the failure and in
  `inspect_generation_request`.

## [0.8.0] - 2026-11-16

### Added

- Remove burned-in titles, subtitles and graphics locally with
  `/remove-graphics` (also `/remove-osg` and `/remove-titles`). PaddleOCR
  proposes text regions with editable boxes and time windows; non-text logos
  can be marked manually. LaMa inpainting or fast FFmpeg fill produces a new
  video copy with audio, leaving the original intact. The AI models download
  once with checksum verification; processing needs no API key or media upload.
- `/zoom` and `zoom_video` zoom toward a chosen point, ease in, hold and
  optionally return, with up to eight timed zooms. The Actions sheet previews
  the motion and lets you pick the focus point directly on the picture.
- Ten free, locally synthesized sound effects, including whoosh, pop, ding,
  impact and zoom sounds. Preview them in the Actions sheet, mix up to sixteen
  cues into a video with `apply_builtin_sfx`, or attach sounds to a zoom.

### Changed

- New goals based on a video use separate Replace character, Twist, Video and
  Finish stages. GPT Image 2.6 edits a locally extracted frame, then makes the
  reviewed twist; MiniMax H3 Max receives both the original video for motion
  and the twist image for appearance. Each paid stage has its own review and
  estimate. Existing storyboard goals keep their saved workflow.
- Chat URL downloads import the whole clip without an approval preview.
  Direct MCP calls retain explicit range options. Audio extraction in chat
  and voice also runs without an approval preview, with ranges still supported.

### Fixed

- Retrying a failed crop or timewarp clears the stale failure before claiming
  the asset, so the retry can start.
- Preserve source-video and reviewed twist references when generating a goal's
  video, and show both references before generation.

### Known limitations

- Local AI graphics removal processes each region of each frame on the CPU.
  It can be slow, briefly delay server responses, and flicker on moving or
  detailed backgrounds. Frame progress and a completion estimate are not yet
  displayed. Fast fill is available for simple backgrounds.

## [0.7.5] - 2026-11-15

### Fixed

- Reduce idle server CPU and database reads across book libraries by updating videobook-engine to 5.9.2.

## [0.7.4] - 2026-11-14

### Added

- A storyboard frame whose clean-up failed offers "Clean with" the other
  clean-up model, Nano Banana 2.1 for a Seedream 5.5 frame and Seedream 5.5 for
  a storyboard saved on Nano Banana, with its own price, and "Try again with"
  the same model. Versions from both models stay selectable.

### Changed

- A short made from a video removes its storyboard's on-screen graphics with
  Seedream 5.5 Edit on Kie instead of Nano Banana 2.1, so it needs a Kie key
  (`KIE_API_KEY`), and the Storyboard step shows a real price per frame. Each
  frame keeps its aspect ratio and resolution. A storyboard saved earlier keeps
  cleaning with Nano Banana 2.1.

### Fixed

- OpenAI and xAI structured text refusals name the model and retain refusal details through chat and queued jobs; chat does not retry a refused request.
- Fal content-policy refusals name the model, explain how to revise the request, and settle at zero cost.
- When the clean-up of one storyboard frame of a short fails, for example
  because the model refuses it, the other frames are still cleaned and the goal
  stays open on the Storyboard tab instead of failing. The failed frame shows
  its error with its own Regenerate and Revise, a frame that never ran says why
  instead of "Not cleaned yet", and the goal tile names how many frames failed.

## [0.7.3] - 2026-11-14

### Changed

- The default TikTok watermark places the handle above the title as solid text with a shadow, without a pill or border.

### Fixed

- Graphics, reframed, stacked, batch and subtitle renders give the new video
  the transcripts of the video it was rendered from instead of queuing a paid
  speech-to-text call for it; a render of an untranscribed video, or one whose
  length changed, is left for you to transcribe. Burning a watermark in place
  and cropping keep the video's transcripts too.

## [0.7.2] - 2026-11-14

### Added

- On-screen graphics can move as well as fade. Each layer has an Enter and an
  Exit choice: Fade, Slide (in from and out to the nearest frame edge), Pop
  (growing from 85% as it fades in), and, for text, Words (the words appear one
  after another). The fade length sets how long each move takes. The editor
  preview and every render move the same way, and layers left on Fade burn
  exactly as before.
- One render can draw subtitles and graphics together. The graphics editor's
  render has a With subtitles switch, with a language choice when the video
  has several subtitle drafts, and the subtitle editor's render has a With
  graphics switch. Either makes one new cell, or a new version of it, with one
  video encode and the subtitles on top. Over MCP, `video_graphics` `render`
  takes `with_subtitles` and `subtitles_revision`, and `caption_video`
  `render` takes `with_graphics` and `graphics_revision`.
- The graphics editor's Frame control reframes the video to 9:16, 1:1, 4:5 or
  16:9, either cropped around a focus point you drag or filled out with a
  blurred copy of the video. The preview and the render lay the graphics out on
  that frame, and a reframed render always makes a new cell (1080x1920,
  1080x1080, 1080x1350 or 1920x1080). With subtitles on, the subtitle draft's
  frame and background are used.
- A graphics template can be applied to up to 50 videos at once: select video
  cells and choose Apply graphics template from the cell menu, or run
  `/apply-graphics-template`. Each video keeps the text typed into its slots,
  its own credit and handle, and its frame, and with Render into new cells (on
  by default) gets its own new cell. A video that fails is reported by itself
  and the others go on. Over MCP this is `video_graphics` op `apply_template`.
- A `/goal` short's Finish tab has a burned title: a Thai headline and an
  English line under it, burned into the watermark's title block when the short
  finishes. Type it, or click Write title, which shows its estimate first and
  makes one text call (asked again once when the answer is not a Thai headline
  with an English line within the slot limits) for three options from the
  short's brief, title, beats and source images to pick from and edit.
  `video_goal` gains the `title` action, `update` stores the title in
  `plan.finish.title`, and a changed title finishes again from the reviewed
  take. A short without a title, or whose saved TikTok watermark template has no
  headline, finishes as before.

### Changed

- `/goal` shorts have no main character. Every image a brief mentions is a
  source image kept as photographed, up to 12, and a brief with no image plans
  the person from its own words. New shorts have no Character tab, and
  `video_goal` has no `character` action. Shorts saved with a character keep it
  read-only and still run and finish with their stored prompts.
- The first video a `/goal` brief mentions becomes the short's storyboard
  instead of one midpoint frame: 4 frames by default, one per shot when it has
  cuts, starting at `@a1 at 3s` when given, captured at no cost. A Storyboard
  stage and tab come before the frame: one estimated Nano Banana 2.1 edit per
  frame removes captions, stickers, logos, credits and shade, and each clean
  frame can be regenerated, revised or set back to an earlier version. The
  planner follows the storyboard's action and camera with the brief's changes,
  the opening frame is made from the source images and clean storyboard frame
  1, and clips never receive storyboard frames.
- `video_goal` `approve` refuses a stage other than the one under review.

### Removed

- Removed `set_video_overlay`, the render-time image overlay, `render_video`'s
  `osg_*` arguments, and `apply_watermark` mode `overlay`. External callers get
  unknown-tool or invalid-argument errors. Use the graphics editor or watermark
  burn instead. Stored overlay render settings are ignored; saved watermark
  profiles with mode `overlay` use `burn`. `render_video` keeps subtitles and
  keyword graphics and does not draw graphics documents.

### Fixed

- The `/goal` planner names a mentioned image or video by the address it had
  when the brief was typed, so the goal's own notebook layout no longer points
  a mention at the wrong cell.
- Subtitle renders, `render_video` and QR outros first check that the host's
  hardware H264 encoder can really encode, and render in software when it
  cannot, so a host that advertises an encoder it cannot load no longer fails
  these renders.

## [0.7.1] - 2026-11-13

### Added

- Kie GPT Image 2.6 Sunburst and Flare, for text-to-image and edits, beside the
  fal endpoints. Edits take up to 16 images plus either a mask or a markup
  image connected to the Markup input, not both. Output is PNG, JPEG or WebP;
  the GIF and SVG formats Kie also offers are left out, as they are on fal. Kie
  bills these models by tokens no request shows, so their estimate stays $0 with
  Apicity's warning until the task reports its cost.
- Kie Gemini Omni 1.2 Flash as one model with four modes: text, frames (a first
  frame and an optional last frame), up to six reference images, and Edit video.
  Clips run 3-15 seconds, and frames default to 10 seconds, the most a clip with
  a last frame can run. An edit sends no duration, follows its source video's
  length and is priced on that length.
- Kie Seedream 5.5 for text-to-image, edits of up to 10 images and layer
  decomposition. Layer decomposition returns up to `max_images` images (30 by
  default) and is estimated at that cap, an upper bound.
- Kie MiniMax H3 Image for text-to-image and edits of up to 16 images. Edit
  prompts name connected images `<Picture 1>`, `<Picture 2>` and so on. Images
  are sized by resolution tier and aspect ratio.
- Kie Kling 4.0 Flash keyframe-to-video and reference-to-video, at 720p for 3-20
  seconds. Keyframe-to-video starts from text or a first frame.
  Reference-to-video takes up to 10 images and 5 videos, and refuses book videos
  that run longer than 20 seconds together before creating work.
- KIE Image Upscale, by a factor of 1, 2, 4 or 8, and KIE Video Upscale, into a
  1080P, 2K or 4K box. An image upscale of a book image is priced at the tier
  its stored size reaches; without a known size the estimate quotes the 8K tier
  and says so. A video upscale is priced on its source's seconds.

### Changed

- `/goal` accepts video references by extracting a frame locally for free,
  skips unusable mentions, and keeps the first 12 usable images. The review
  panel explains each adaptation. Lengths are clamped to 5–60 seconds, extra
  quoted beats are fitted or folded in, and a missing OpenAI key produces a
  reviewable plan from the brief. Revise feedback accepts @mentions and up to
  2000 characters. Video character references also use extracted frames, and
  a character without reference images can generate a frame from its saved
  name and description. Paid generation keeps its approvals and estimates.
- `/goal` shorts no longer start with a cold open; Finish keeps the reviewed
  take and burns the saved watermark. To add a cold open, use
  `/edit-cold-open` on the finished video.
- A new `/goal` short opens on its Character tab, and the tab you choose stays
  open while the short updates. The Character tab shows the notebook's images,
  the ones the brief mentioned first, and takes an upload: pick up to four to
  use as they are, or to make the character sheet from. A sheet made from
  pictures keeps that person's face, hair, build and clothes.
- Download actions and `/download` in a non-loopback browser now save the
  original file through the browser. Local pages and direct MCP Downloads
  exports keep copying to the server Downloads folder.
- The model pickers rank the new Kie endpoints: GPT Image 2.6 on both image
  boards, Seedream 5.5 for text-to-image and edits, and Gemini Omni 1.2 Flash
  for text-to-video, references and video edits. Kie Wan 3.0, Wan 3.0 Prime and
  Seedance 2.5 also carry their video-editing ranks; Wan 3.0 edits a video
  connected in its References mode.
- The GPT Image 2.6 prompting guide covers its Kie controls beside fal's.
- Every @apicity package moves to 0.28.0. Apicity drops KIE's withdrawn
  Midjourney calls, which Videobook never used.
- `@hono/node-server` resolves 2.1.8, and the dependency override now requires
  at least that version. 2.1.7 fixed `serveStatic` with `allowPercentInPath`,
  which Videobook does not use: Express serves its files and the MCP endpoint
  uses only Hono's request listener.

### Fixed

- An image the brief mentioned that then becomes the main character is no
  longer also sent as a place or prop reference when the short's frame is
  approved.

### Removed

- The `video_goal` tool no longer accepts `start_seconds` or `end_seconds`.

## [0.7.0] - 2026-11-12

### Added

- `/goal` makes a short: a real-looking phone video of 5 to 60 seconds starring
  the book's main character, who never speaks. A brief needs no @mention;
  mentioned image cells become place or prop references for the opening frame.
  The goal panel reviews it in four steps, Character, Frame, Video and Finish,
  and every paid step has its own approval and estimate. The frame uses GPT
  Image 2.6 and the clips MiniMax H3 Max through fal (`FAL_API_KEY`); planning
  and revising use `OPENAI_API_KEY`.
- Revising a short's frame or clip rewrites that frame prompt or beat with the
  feedback before the paid step, replacing any sentence the feedback
  contradicts, and saves it in the short. The clips' rule line films the phone
  footage from someone off screen, and planned beats call the camera the camera,
  so the main character holds a phone only when the brief gives him one.
- A main character saved per book, by default "a man in a green shirt", with
  image cells or a GPT Image 2.6 character sheet as his references
  (`video_goal` action `character`).
- Shorts longer than 15 seconds continue in up to four H3 Max Extend clips, one
  approval each; Add a beat appends one up to 60 seconds.
- `video_goal` action `check` looks at a frame or a clip's new footage for AI
  tells and lists up to five advisory findings. It runs only when asked and
  never blocks a step.
- `generate_video` takes `transcribe: false` for footage with no speech. The
  video is processed without the automatic speech-to-text pass, keeps that
  choice when it is processed again, and `reconcile_project_work` does not
  backfill a transcript for it. A short's clips, continuations and finished
  video are made this way. Imported and recorded videos are transcribed as
  before.

### Changed

- Goals saved by earlier versions are read-only tiles. Their status lists
  their outputs by address and their finished video; they answer `list`,
  `status`, `cancel` and `dismiss`, and one still planning, in review or
  running is stopped on its first read. Nothing in the book is deleted.

### Removed

- The `assemble_goal` tool and the `assemble_goal` and `combine_goal` jobs.
- The `video_goal` actions `assemble` and `combine`, the `shot_indexes`
  argument, the `storyboards` stage, and plan versions 2 and 3 in `plan`: Goal
  mode no longer offers styles, storyboards, ending frames, multi-clip
  assembly, combined videos, Nano Banana scenes or Seedance clips.

### Fixed

- A generation step in a notebook chain fails with the provider's message when
  the generation fails or its output times out. The step and the run used to
  report completed with an asset that had no media.

## [0.6.2] - 2026-11-11

### Added

- fal GPT Image 2.6 Sunburst and Flare, for text-to-image and edits. Edits
  take up to 16 images plus either a mask or a markup image, a transparent PNG
  of circles, arrows and notes connected to the new Markup input. A mask and a
  markup image cannot be combined. Output is PNG, JPEG or WebP; the GIF and
  SVG formats these endpoints also offer are left out because a book image is
  stored as one of those three.
- fal Gemini Omni 1.2 Flash for text, frames, references, edits, extensions
  and upscales. Clips run up to 15 seconds. Frames with a last frame stop at
  10 seconds, which is the default length there. Extend continues a connected
  video by 3-10 seconds, and upscale re-renders one at 720p, 1080p or 4K.
- fal Seedance 2.0 Mini for text, frames and references at 480p and 720p,
  priced from the @apicity/cost token formula at $0.007 per 1,000 tokens.
  References that include a video or audio clip have no published price yet,
  so their estimate stays unpriced and says why.

### Changed

- Every @apicity package moves to 0.27.3.
- MachGen MiniMax H3 Turbo takes 1-15 second clips; it used to start at 4.
- The model pickers rank by the 2026-11-11 top-10 boards. GPT Image 2.6 leads
  both image boards, Gemini Omni 1.2 Flash is ranked for text-to-video,
  references and video edits, and HeyGen Video image-to-video is now ranked.
  The Kie Grok Imagine Video 1.5 preview moves to the unranked group. Hidden
  models are listed only while they are on a board, so KIE and fal GPT Image 2
  Edit, fal GPT Image 1.5, KIE Seedream 5 Pro Edit and fal Wan 3.0 and Wan 3.0
  Prime image-to-video leave the picker again. They can still be called by id.
  GPT Image 2.6, Gemini Omni 1.2 Flash and the other dynamically priced fal
  models use fal's historical per-call average when `FAL_ADMIN_API_KEY` is set.

## [0.6.1] - 2026-11-11

### Changed

- The graphics editor takes less room and shows more of itself at once. One
  header row carries undo, redo, the save state and the render output beside
  Render and Close; templates are one toolbar row; the quick fields sit beside
  an inspector that shows one section of the selected layer at a time; and the
  layer list and the timing strip are one timeline, with a seconds ruler that
  scrubs the preview and handles that trim the selected layer. The transport
  under the preview is play, time and mute, so it no longer runs into the
  controls. Suggested headlines and translations list beside the fields
  instead of pushing them down.
- The Credit field edits the handle a look draws when the look has no credit
  line, so the field and the preview show the same text.
- The default look (TikTok title) carries the handle as the first line of the
  title block, above the headline and for the whole clip, instead of a
  separate chip at the top for the first seconds. Videos with saved graphics
  keep theirs, and the watermark that `apply_watermark`, goal finishing and
  `/watermark` burn is unchanged.

### Fixed

- Graphics and subtitle renders made as a new video now go through video
  processing like every other new video. The new cell plays a lighter preview,
  and the copy gets analysis frames, its audio as MP3 and a waveform, so
  watermark placement and analysis can read it and `doctor` with `fix: true`
  reports it healthy instead of rebuilding it. Renders made before this change
  get the same files from `doctor` with `fix: true` and their `asset_id`.
- Regen post in the post sheet (`draft_post_copy`) no longer fails with "No
  frames to analyze" on a graphics or subtitle render made as a new video.
  `analyze_video` now extracts and keeps the frames of a video that has none
  stored before it analyzes it, so renders made before this release can be
  analyzed without a `doctor` fix first.
- The Actions sheet reviews `video_graphics` and `caption_video` by the
  operation chosen in the form instead of warning about charges for every
  one. Only the paid operations (`suggest` and `detect_regions` for graphics,
  `prepare` for subtitles) say they may incur provider charges and show a
  cost estimate; deleting a template, rendering with `output: replace` and
  discarding a subtitle draft say they change or remove content; every other
  operation shows neither. A paid action whose cost cannot be estimated shows
  "Cost estimate unavailable" without the estimator's internal "no cost
  adapter registered" message.

## [0.6.0] - 2026-11-11

### Added

- `video_graphics` takes `op: render` with `expected_revision`, `source_hash`,
  `request_id` and `output` and burns the reviewed graphics into the video in
  the background. `output: new` (the default) writes a copy into a new video
  cell below the source, and a later render adds a version to that cell;
  `output: replace` rewrites the source video, keeps its earlier version in
  history and clears the saved graphics. Each layer shows only inside its time
  window with its fades. A retry with the same `request_id` returns the same
  render, and `get` reports the latest render and any graphics already burned
  into the video.
- `/overlay @a1` (also `/osg` and `/graphics`) opens a graphics editor in the
  composer: a live preview of the video with its graphics, quick fields for
  the headline, second line and credit (the downloaded clip's credit is
  offered), starter looks that keep the text already typed, autosave with
  undo and redo, and Render into a new video cell or in place. A video
  without graphics starts from the default look: the TikTok handle, a big
  Thai title and an English line under it. `/overlay @a1 @b2` adds the image
  as a layer at the top left of the safe area. Opening the editor on a copy
  that already has graphics drawn in offers its source instead.
- Graphics templates, saved per book. The editor's template row lists the
  starters and the book's saved templates: save the current look under a name
  (its headline, second line, credit and handle are left empty, so each video
  keeps its own), apply it to another video while keeping the text typed
  there, update, rename or delete it, and make a template or a starter the
  look that videos without graphics start from. Templates can be copied from
  another book together with the images their layers use; a template whose
  image was deleted stays usable and reports that layer as missing.
  `video_graphics` takes `op: save_template`, `rename_template`,
  `delete_template`, `set_default_template` and `copy_templates`, and `get`
  returns the book's templates and `default_template_id`.
- The graphics editor lists the layers and edits the selected one in an
  inspector: add text, an image from the book, a QR code or a shade; rename,
  show or hide, reorder, duplicate or delete a layer; place it on a
  nine-point grid inside the safe area, the inset frame or the whole frame;
  and set its opacity, its size and, for text, the width, alignment, backing
  plate and each line's text, slot, icon, font, size, colour, case, line
  limit, accent stroke, outline and shadow. Graphics also opens from the
  video cell menu, the media dock and typed or spoken chat, which can fill
  the headline, second line and credit; nothing renders until Render is
  pressed.
- Layers drag, resize and snap to the safe area, the centre lines and the
  other layers on the preview (Alt, Ctrl or Command moves freely). Arrow
  keys nudge, Delete removes and Ctrl or Command+D duplicates, each as one
  undo step. Each layer has a time window (the whole clip, the first or last
  N seconds, or a custom window from the playhead) with a fade, shown on a
  strip under the transport, and the render shows the layer only then.
  Under 900 px the editor stacks and takes touch drags.
- Suggest on the headline field offers 3 to 5 headlines (Thai by default)
  written from the video's existing analysis, transcript and download text,
  and Translate on the second line offers translations of the headline
  (English by default). Each press is one paid model call; it never starts
  transcription or analysis, and nothing is applied until an option is
  picked. `video_graphics` takes `op: suggest`.
- The layer list warns when a layer covers a face or on-screen text already
  found in the video while it is shown, and Find clear spot in the inspector
  moves the layer to the clearest of its nine spots as one undoable step. It
  is free when the layer's frames were already checked and says when it
  needs a paid vision check first. `video_graphics` takes
  `op: check_placement` and `op: detect_regions`.

### Changed

- `/overlay` no longer opens the render-time overlay form. The
  `set_video_overlay` tool still works for `render_video` outputs.
- `/watermark @a1` and chat watermark plans open the graphics editor in
  watermark mode: the platform's watermark (for TikTok the handle, an empty
  Thai title and an English line, no QR code), a TikTok/X switch, Replace
  video as the default output, and Save as default watermark, which
  `apply_watermark` and goal finishing then burn. A chat plan's platform,
  handle and QR choice open in the editor, where position, opacity and
  timing are set. The separate watermark review is gone. `video_graphics`
  takes `watermark: true`, `op: save_watermark` and
  `op: set_watermark_template`.
- `apply_watermark` burns and goal finishing draw the watermark with the
  graphics renderer, and `include_qr` defaults to false: the default TikTok
  watermark is the handle alone until a title is typed or a saved watermark
  template adds more. `include_qr: true`, or a saved watermark template with
  a QR code, adds the QR code back, and it still decodes to the profile URL.
  A saved watermark template can carry a headline, a credit
  (`source_asset_id` fills it from another video) or a logo, and
  `card_asset_id` draws as an image layer. `wait: false`, `position: auto`
  and the saved profiles behave as before.

### Fixed

- A downloaded video keeps its source URL, platform, uploader, title and
  description after an in-place edit such as a trim, crop, watermark burn,
  in-place subtitles or graphics. The graphics credit is still filled for it,
  and its source link still reaches chat. The edit is still recorded as the
  video's latest origin.

## [0.5.1] - 2026-11-10

### Added

- `video_graphics` MCP tool with `op: get | update` for the on-screen
  graphics drawn over a video: text blocks, images, QR codes and shades, each
  with a position, size, opacity and time window. `get` reads the saved
  layers, or for a video without any the default look (the book's TikTok
  handle, an empty Thai title and an English line, no QR code), with the
  handle, profile URL and source credit that fill its slots and the starter
  layouts. `update` saves edits or a replacement document against
  `expected_revision` from `get`, and a stale revision comes back as a
  conflict that carries the current one. Saved graphics are not drawn into
  the video yet.

### Changed

- Gemini Omni references, Grok Imagine Video 1.5 references and Kling o3
  prompts name connected inputs with each provider's documented markers:
  `<IMAGE_REF_0>` and `<VIDEO_REF_0>` for Gemini Omni on fal and WaveSpeed,
  `<IMAGE_0>` for Grok 1.5 on fal, WaveSpeed and xAI, `<<<image_1>>>` and
  `<<<video_1>>>` for the Kling o3 edit on WaveSpeed, and `@Image1` and
  `@Video1` for Kling o3 on fal. Notebook prompts keep their `@image1` slot
  mentions.
- MachGen Topaz upscales are priced with MachGen's free quote instead of
  showing $0. `estimate_cost` and notebook plans quote an upscale of a MachGen
  output when `MACHGEN_API_KEY` is set, and every Topaz job is quoted when it
  submits, so its usage row keeps the quoted estimate beside the billed
  charge. A video MachGen must upload is quoted only at submission, and a
  failed quote leaves the estimate unpriced as before.
- Every @apicity package moves to 0.27.2. MiniMax H3 Max extend, insert and
  reference videos are quoted from their duration and resolution at the
  published per-second rate instead of fal's per-call average, so a 2K extend
  of 5 seconds quotes $1.60 and one of 15 seconds $4.80 instead of $0.32.
  Reference tokens are not counted, so the generation editor, plans, Jobs
  rows, chain steps and cell costs show the quote as "at least" the figure
  with the reason. H3 Max 3D and lip sync are quoted the same way when the
  source length is known. FLUX 3 Max video estimates follow fal's current
  promotion: $0.085 a second at 720p and $0.145 at 1080p.
- fal models quoted from fal's historical per-call average keep that quote
  beside the billed charge once fal reports the call's billable units, so cell
  and run totals set the estimate against the actual. The generation payload,
  plans, chain review and usage rows say the figure is a per-call average, not
  this request's price.
- Thai subtitles use a bundled Noto Sans Thai (OFL) instead of a subset
  downloaded from Google Fonts, so they render without network access.

### Fixed

- Subtitle renders, `render_video` and QR outros no longer fail on Linux hosts
  without an NVIDIA GPU. Remotion picked the `h264_nvenc` encoder there even
  without `libcuda`, so every render job failed; a render now falls back to
  software encoding when a hardware encoder cannot open and stays in software
  for the rest of the process, while hosts where hardware encoding works keep
  using it.
- A generation cell's cost breakdown no longer covers the Inputs, Model and
  Payload panels of its editor once the cell has three or more provider calls.
  The editor keeps its minimum height, and the per-call list is folded behind
  an "N calls" disclosure that scrolls inside the dock when opened. A cell
  with no recorded calls no longer shows an empty separator.
- A fal call that fal reports as 0 billable units, such as a request it
  rejects when the result is read, settles at $0.00 instead of staying at its
  quote for good, so cell, run and book totals are no longer left partial. A
  failed call shows as "Failed, not billed" with fal's reason, the book usage
  list says "Not billed", and `list_jobs` returns each job's `notBilledCalls`.
- A fal result that comes back without its billable units, as when it is read
  hours after the job finished, labels that call "Awaiting bill" instead of
  "Estimate". A later read that carries the units still sets the actual
  charge.
- A fal generation no longer fails for good when a status or result check
  answers 408, 429 or 499. The task stays pending for the next check, as
  MachGen and WaveSpeed tasks already did; other 4xx answers still fail it.

## [0.5.0] - 2026-11-09

### Added

- Usage costs set the quoted estimate beside the actual for each notebook
  cell, run and job. The cell inspector shows a cell's cost and, while it
  runs, the run's, call by call, with usage-only, free and unavailable calls
  explained. A total is marked partial while a call is unsettled or unpriced.
  Job rows and the book usage popover show the estimate against the actual.
  `get_book_usage` returns these totals and takes `scope.cell_id` or
  `scope.run_id` for one cell or run, and `list_jobs` includes each job's
  usage totals.

- WaveSpeed adds nine models: Seedance 2.0 References and Edit, Wan 2.7 Edit,
  HappyHorse 1.1 References, HappyHorse 1.0 Edit, Gemini Omni 1.1 Flash
  References, Grok Imagine Video 1.5 References, Kling o3 Pro Edit and Runway
  Aleph 2 Edit. Runway Aleph 2 takes a first frame, a last frame and timed
  keyframes. Estimates for the edits and Seedance 2.0 reference videos use the
  connected videos' durations.

- The MachGen Topaz upscale models can upscale any book video, not only
  MachGen's own outputs. The job sends the source through MachGen's upload,
  and sources of 32 MiB or more are refused before any MachGen call.

### Changed

- Video edits, lip sync, upscale and motion control no longer default to a
  9:16 aspect. Those models leave aspect unset, so a provider that follows an
  omitted aspect keeps the source framing. An explicit setting or a remembered
  notebook aspect still wins. Text, image and reference generation, and the
  explicit reframe models, still default to 9:16.

### Fixed

- fal's H3 Max edit and extend models no longer fail with a 422 when the
  source video is over 50 MiB. A larger source is re-encoded to H.264 under
  the cap, keeping its resolution, frame rate and audio, and a clip too long
  to fit at usable quality stops before upload with a message to trim it.
- A fal request that fal rejects when its result is read is recorded as
  failed, so its estimate no longer counts as spend.
- On Node 22, provider requests no longer fail at random with "Cannot
  construct a Request with a Request object that has already been used" when
  garbage collection runs during the usage price lookup.

## [0.4.3] - 2026-11-07

### Added

- Generation inputs can be selected, reordered and edited as named slots in
  the notebook inspector and chat review, with per-input controls, thumbnail
  previews and prompts that keep their references when cells move.

- `cancel_job` can cancel a leftover provider task by artifact and expected task
  ID after local jobs finish, preserving media and recording the cancellation.

- Portable `export-book` and `import-book` CLI commands preserve book identity,
  media versions, notebooks, revision history, and posting records in a
  checksummed archive. They coordinate with a running local app; imports reject
  existing names/IDs and start automatic schedules paused. Upload archives
  manually and explicitly resume schedules with `set_book_automation`.

- WaveSpeed is a new video provider with 23 models: Seedance 2.5 (text,
  image, references and video edit), Seedance 2.0, MiniMax H3 (text, image,
  references and edit), Wan 3.0 (text, image, references and video edit),
  HappyHorse 1.1, Gemini Omni 1.1 Flash (text, image and video edit),
  FLUX 3, HeyGen Video and Grok Imagine Video 1.5. Each WaveSpeed endpoint is
  its own catalog model, named with a "(WaveSpeed)" suffix, and estimates use
  the @apicity/cost WaveSpeed list prices. A submission becomes a
  `wavespeed_media` provider task that the reconcile poll completes from the
  prediction's output URL. `WAVESPEED_API_KEY` is a managed key; without it,
  generation stops before an asset is created and WaveSpeed predictions stay
  unpolled. Usage rows, provider task status and the task panel include
  WaveSpeed.

### Changed

- Every @apicity package moves to 0.27.1. Usage and price forecasts use the
  shared cost APIs, including provider-reported charges, fal billable units
  and cached realtime audio, image and text tokens. Retired fal Sora 2 models
  are removed.
- `videobook-engine` 5.9.1 preserves the existing schema and fixes portable
  book snapshots on Windows.

### Fixed

- Windows book exports no longer fail with "output file is in use by another
  connection" when creating the catalog snapshot.
- The installed web UI loads when its installation path contains a hidden
  directory.
- Recovery safely rebuilds video derivatives, and generation input dialogs
  preserve the selected notebook cells and the inspector's model choice.

## [0.4.2] - 2026-11-01

### Added

- `/split @a1 at scenes` reviews detected camera cuts one at a time, with
  large before and after frames, three frames on each side to move the cut
  to, the usual nudges and a ±1s loop across the cut. K keeps a cut, X
  removes it, J goes back and ← → nudge by a frame. A filmstrip marks each
  cut's status and adds a cut on double-click, removed cuts can be restored,
  and weaker candidates can be added for review in one step.
- `split_video_at_scenes` splits a notebook video into one clip per scene: it
  detects camera cuts, reusing a cached `detect_scenes` result, then adds a
  split cell and one output cell per scene below the source and runs it.
  Pass `cut_points_seconds` to split at reviewed times instead.
- The Kie Grok Imagine Video 1.5 preview takes a loop image (`@loop`) and up
  to four timed keyframes (`@keyframe1`-`@keyframe4`) in notebooks and
  `generate_video`. Keyframes without a time are spaced evenly over the clip.
- MachGen MiniMax H3 Omni turns image or video references into a 768p clip
  of 1-15 seconds at 0.02 USD/s. `generate_video` accepts it, and like
  MachGen's own app the model picker leaves it out.

### Changed

- `detect_scenes` places camera cuts on the exact frame and scores each
  frame's change against the surrounding half second, so hard cuts in dark
  or low-contrast footage are no longer dropped. The default minimum score
  is 5, and `detail: "full"` also returns every cut, motion settle and a
  filmstrip.
- The split editor has a cut editor under the source player: large before
  and after frames, an eight-frame strip where clicking a frame moves the
  cut, and nudges of one frame, 0.1s and 1s. Its Across cut loop replaces
  Surroundings.
- `@apicity` 0.24.0. MachGen image edits take up to 16 images for GPT Image
  2, GPT Image 2.5 Sunburst and Flare, and up to 14 for Nano Banana 2 and
  2.1, up from nine.
- MachGen MiniMax H3 Turbo estimates follow MachGen's current 0.015 USD/s
  promotion.

### Fixed

- A Grok Imagine Image 2.0 generation with connected images that fails before
  reaching xAI is captured under `v1.images.edits`, the endpoint it would have
  posted to, instead of `v1.images.generations`, so `apicity har report`
  resolves it.
- Notebook generation previews for Grok Imagine Image 2.0 name the xAI image
  endpoint, `v1.images.edits` with connected images and
  `v1.images.generations` without, instead of the video endpoint.

## [0.4.1] - 2026-11-01

### Added

- Optional Omkar trending source for research schedules when `OMKAR_API_KEY`
  is set, through `@apicity/omkar`. Status reports omkar as not configured
  when the key is unset. The default Thailand schedule makes one trending
  request per sample and does not retry it.
- `@apicity` 0.23.1, including the ElevenLabs `scribe_v2` cost rate.
  MachGen Seedance 2.5 and 2.0 estimates follow that package's public pricebook.
- Every fal video endpoint in Apicity, including Seedance 2.0 and 2.5, the
  MiniMax H3 family (LoRA, extend, 3D, lip-sync, camera controls and Max
  Turbo reference-to-video), Kling O3 Pro and v3, FLUX 3, Wan 2.7, Gemini
  Omni Flash, LTX 2.5, Luma Ray 3.2, HappyHorse 1.0 and 1.1, Grok Imagine 1.5,
  Cosmos 3, Sora 2, Veo 3.1 and HeyGen video tools. fal also adds Krea 3
  text-to-image and edit, Mirelo video-to-audio and Topaz image upscale.
- xAI Grok Imagine Video 1.5 with first and last frames, Grok Imagine Video
  1.5 Lite, and Grok Imagine Image 2.0 for text-to-image and edits.
- MachGen GPT Image 2, GPT Image 2.5 Sunburst and Flare, and Nano Banana 2
  and 2.1 for text-to-image and edits of up to nine images; MiniMax H3
  Sharpen for MachGen's own H3 videos; and reference-video edit and extend
  on MachGen models that support them.
- Extend video and Upscale video actions on video cells. Upscale uses
  MachGen's 2K regeneration for MachGen MiniMax H3 videos and otherwise the
  first configured Topaz upscaler from MachGen, fal or Kie.
- Live splice preview in the splice inspector and the chat splice review: it
  plays the first clip into the second at the predicted cut, and a
  frame-match curve sets the overlap, with a best-match jump and a quality
  grade. The read-only `preview_splice` tool scores the cuts, and
  `splice_video` cuts where the preview shows.
- `change_video_speed` retimes a section with `start_seconds` and
  `end_seconds`, and its review sheet edits the range, speed and target
  duration in place with a live preview.

### Changed

- ElevenLabs `scribe_v2` speech-to-text usage is estimated from the audio
  duration already known to the transcribe, caption, sync, render, archive,
  extend and sound-removal paths. A request with no duration stays unpriced.
- `trending_research` without arguments creates or addresses the Thailand
  schedule (Asia/Bangkok, 00:30 cutoff, four samples, top 10), and
  `/trending schedule` and `/trending TH` both work.
- The Post inspector shows a live preview, Clip, Caption, Deliver, Link and
  Results progress, a platform picker, a caption counter against the
  platform limit and a delivery rail for iPhone, download and X.
- Save to iPhone has a compact caption and an animated iCloud upload status,
  including progress a sync relay reports for servers without iCloud Drive.
- The composer's voice control is a phone button that rings while a call
  connects and hangs up on hover; the text button ends a call and returns to
  typing, and send sits beside the chat model menu.
- Notebook cells show tags naming where their wires go instead of bare port
  dots.
- Workspace action settings use a compact grid, so actions such as
  `/trending` fit on screen.
- Watermark handles default to 28px of vertical padding.

### Fixed

- Research runs that earlier builds left with stale download errors settle
  on the next scheduler tick, and their rank cells, summary and status
  recover without new downloads.
- Research archive spend stays visible after retention deletes a day book:
  archive usage moves to the control book, and `trending_research` status
  reports it.

### Security

- `@modelcontextprotocol/node` 2.1.2 and `@hono/node-server` 2.1.5.
  `hono` is no longer a direct server dependency; the SDK depends on it.

## [0.4.0] - 2026-10-28

### Added

- Daily TikTok research books with ranked clips, source provenance and a
  download-status summary. Country schedules support local cutoffs, sampling,
  ranking, retention and optional downstream processing; repeated cuts reuse
  the same day book, and schedules resume and catch up after a restart.
- `trending_research` MCP tool with `schedule`, `unschedule`, `list`, `run`
  and `status` operations, also available through `videobook run` for cron.
- Endless public trends and TikTok Creative Center adapters through Apicity,
  with normalized sightings, source health and promoted-content filtering.

### Fixed

- TikTok downloads use yt-dlp browser impersonation when available, optional
  cookies, pacing and retries, with failure reasons retained on research cells.
- Research rank cells and the summary now follow download completion and retry
  recovery, clearing stale errors after a successful download.

## [0.3.3] - 2026-10-27

### Added

- A TikTok-style subtitle editor in the chat composer. `/subs @video`, a
  video cell's Subtitles menu item, or asking chat or voice for subtitles
  opens it beside the chat: a portrait preview that plays with audio and
  highlights each spoken word, an editable transcript (text, timing, hidden
  and inserted words, phrase splits and joins), style, size, colours,
  outline, padding, language, frame and timing controls, and a draggable,
  keyboard-adjustable vertical position for all phrases or one. Drafts save
  as you edit, export to SRT or WebVTT, and Render creates a new subtitled
  video cell below the source (later renders become versions of it). The
  source video is never changed.
- `caption_video` MCP tool with `op: get | prepare | update | render`. `get`
  reads the draft and preparation status without starting work (`detail:
  full` adds the document, face/text regions and loudness envelope);
  `prepare` starts word-timed transcription, vocal timing, optional face
  and on-screen-text placement and translation; `update` saves edits, a
  replacement document or a resolution (`reseed`, `realign`,
  `keep_timings`, `discard`) against `expected_revision`; `render` takes the
  reviewed revision, `source_hash` and a stable `request_id` and returns the
  same job on retries. Only `prepare` spends money.
- Caption analysis is keyed by content: repeated or concurrent requests reuse
  one job, cached results return without provider calls, a failed refresh
  keeps the last result, and results for a video that changed mid-analysis
  are discarded. Subtitles render with bundled Montserrat and Anton (OFL),
  load Noto Sans subsets on demand for other scripts, and handle
  right-to-left text.
- `force` on `transcribe`, `translate_subtitles`, `describe_image`,
  `detect_scenes`, `suggest_cuts`, `suggest_sfx` and `analyze_jokes`
  (`analyze_video` already had it) to run again on unchanged inputs.
- Subtitles can replace the video in place instead of adding a new cell:
  choose Replace video beside the subtitle editor's export buttons. Render
  burns the subtitles into the source video, keeps its earlier version in
  history, and the cell shows RENDERING until the job finishes.
  `caption_video` render takes `output: "new" | "replace"`.
- `/post` posts a clip in one step. One sheet offers three destinations:
  iCloud · iPhone, Download (the clip and caption.txt download to this
  computer for a manual upload) and X, now or scheduled. Applying a
  destination creates the Post when needed, freezes the clip and caption and
  delivers them. A clip's menu offers Post…, and a Post's menu offers Save to
  iPhone and Download.
- `/files` serves an artifact file as an attachment when given
  `?download=<name>`, so download links save instead of playing inline.
- Eighteen more MachGen video models. The picker offers LTX 2.3 Pro,
  MiniMax H3 Turbo, Seedance 2.0 Fast and Mini, Kling 3.0 and Kling 3.0 Omni,
  Veo 3.1 and Veo 3.1 Fast, Pixverse V6 and C1, HappyHorse 1.0 and Grok
  Imagine Video. Wan 2.2 A14B, Vidu Q3, Q3 Turbo, Q3 Pro, Q3 Pro Fast and Q4
  Preview, which MachGen hides from its own picker or keeps private, are
  available through `generate_video` and `list_generation_models` with
  `include_hidden`. Each model offers the resolutions, lengths, aspect ratios,
  frames and references MachGen accepts for it and is priced from MachGen's
  pricebook. Kling 3.0 Omni takes multi-shot settings: `shot_type:
  "intelligence"` lets the model plan the shots, and `"customize"` takes
  `multi_prompt` and `shot_durations`, which must add up to the duration.
- MiniMax H3 2K regeneration (`machgen:MiniMax-H3/upscale`, available through
  `generate_video`): connect a 5-15 second MiniMax H3 768p video that MachGen
  generated, and MachGen renders it again at 1440p from its original prompt
  and inputs. It costs $0.05 per second of the source, counted twice (in and
  out). Other videos and URLs are refused before anything is spent.

### Changed

- The posting MCP tools shrink from 15 to 8. `post` takes `to: icloud |
  download | x | draft` with `asset_id` for a new Post or `post_cell_id` for
  an existing one. `list_posts` reads one Post with `post_cell_id` and the
  X posts waiting to publish with `status: "scheduled"`. `update_post` takes
  `url` and `posted_at` after posting by hand, and `cancel_schedule` to turn a
  scheduled X post back into a draft. `record_post_metrics` without values
  fetches the current X metrics. `service_status` with `service: "icloud"`,
  `book_id` and `post_cell_id` reports whether a Post's files finished
  uploading.
- The Actions form and a timeline track's add-clip chooser are no longer
  modal dialogs. Both open as a review docked in the chat composer, like a
  generation review: Apply, or Enter on `/apply`, runs the action or adds the
  chosen clip, and Cancel, Escape or `/cancel` closes it. An action that needs
  confirmation shows its review and estimated cost on the first Apply and runs
  on the second; read results and their links stay on the review. In the
  fullscreen timeline editor the add-clip review docks at the editor's foot.
- Image models default to 2K again (or the highest resolution they offer
  below 2K) instead of their highest resolution; 4K stays available to
  choose. New goals plan their scene at 2K. Video models keep their highest
  resolution, and a resolution a notebook remembers from a cell still applies.
- Render in the subtitle editor no longer waits for the video: it queues the
  render, closes the editor and frees the chat, and the chat turn follows the
  job until the subtitled copy or the updated video is ready. `caption_video`
  render also returns the job's `job_id`, `status` and `output_artifact_id`
  at the top level.
- Every analysis tool is keyed by the content it reads: speech-to-text by the
  transcribed audio and settings, translations by the timed transcript and
  language, video analysis by the video and the transcript it used, image
  descriptions by the image, scene scans by the video, cut and sound-effect
  suggestions by the video, transcripts, analysis and instructions, and joke
  analysis by the timed transcript. A repeat returns `status: "cached"`
  (suggestions and jokes include the earlier entries) without a provider
  call, a job or a write; otherwise the tools return `queued` or `running`
  with a numeric `job_id`, and concurrent or forced requests join one job.
  These tools no longer return `enqueued`, `already_analyzed` or string job
  ids.
  Automatic transcription and analysis jobs skip the provider when their
  result is current, results whose inputs changed mid-run are discarded, a
  failed refresh keeps the previous result, and undoing an edit serves the
  earlier analyses again. Sidecars written by earlier versions are adopted
  once instead of being paid for again.
- `describe_image` returns the script asset it already wrote for an unchanged
  image instead of creating a new one per call.
- Captions, keyword titles and watermark placement share one cache of face
  and on-screen-text regions per video frame, so each pass only sends frames
  no earlier pass analysed.
- A render with a translated `subtitle_language` fails with the reason when
  the translation cannot be made, instead of burning the original language.
- Editing a video's picture or sound still deletes its video analysis and,
  for sound or timing edits, its transcripts; scene scans, suggestions and
  joke analyses are kept and simply stop matching the edited media.
- Thai, Lao, Khmer, Burmese, Chinese and Japanese speech is read as words.
  ElevenLabs returns these scripts a letter at a time; transcripts,
  subtitles, SRT exports, the transcript card, search text, suggestions and
  translations now join the letters into dictionary words without spaces
  between them, Thai syllables the dictionary does not know (loanwords,
  colloquial particles such as เหรอ) stay whole, and a space in Thai ends a
  subtitle phrase so it is never silently dropped. Subtitle phrases are
  measured by visible width (Thai vowel and tone marks take none, CJK
  characters take two), the seven-word cap applies only to spaced scripts,
  and a clause too long for one phrase splits into the fewest even phrases.
  The Impact and Highlight render styles no longer put gaps between Thai or
  CJK words. Short Thai and Chinese speech now counts as dialog, so it is
  transcribed automatically. Translations from Thai send whole clauses to the
  translator, and translations into these languages time real words instead
  of character pairs. Subtitle drafts saved by earlier versions are
  discarded, and caption vocal timing is measured again once per video.

- `/alive` opens the new subtitle editor. Saved Alive caption settings seed
  the editor's style, a matching saved Alive analysis is reused instead of
  being paid for again, stored renders that still use the `alive` subtitle
  style render through the new captions, and queued `analyze_alive_captions`
  jobs run caption preparation.
- `render_video` and `render_project` no longer accept `highlight_style:
  "alive"`; use `caption_video` for word-timed subtitles.

### Removed

- The `create_post`, `get_post`, `link_post`, `save_post_to_icloud`,
  `post_icloud_sync_status`, `refresh_post_metrics` and
  `upload_post_to_dropbox` MCP tools and their slash commands. Use `post`,
  `list_posts`, `update_post`, `record_post_metrics` and `service_status`
  instead.
- Dropbox delivery: the Dropbox connection in `connect_service` and
  `service_status`, its Settings card and the `@apicity/dropbox` dependency.
  It needed a Dropbox app that was never configured, and Download covers
  manual uploads.
- The `alive_captions` and `set_alive_captions` MCP tools and the
  full-screen Alive captions studio. Use `caption_video` and the subtitle
  editor instead.

### Fixed

- A Post delivery that finishes no longer overwrites a destination chosen
  while it was still running.
- Settings shows the selected project's storage after switching projects
  while a storage check for the previous project is still loading.
- Trimming an audio asset updates its recorded duration, streams and
  waveform, so the library and timeline report the trimmed length.

### Security

- Dependencies move to patched releases: the MCP TypeScript SDK server and
  client 2.4.0, vite 7.3.7, vitest 4.1.12, zod 4.6.7 (also inside Remotion
  Studio, through an override), undici 7.30.1, hono 4.13.14, body-parser
  2.4.0, follow-redirects 1.16.2, fast-uri 3.1.9 and ip-address 10.7.5.
  `npm audit` reports no vulnerabilities.

## [0.3.2] - 2026-10-26

### Added

- The KIE Grok Imagine Video 1.5 preview's 1080p tier, priced at $0.04 per
  second. At 1080p it takes exactly one image (`image_urls`); 480p and 720p
  still take more.

### Changed

- Every `@apicity` package is at 0.19.0.
- The KIE Grok Imagine Video 1.5 preview defaults to 1080p, its highest
  resolution, as `kie:grok-imagine/image-to-video` already does. A request
  with more than one image needs 480p or 720p and is refused before
  anything is spent.
- The KIE Grok Imagine Video 1.5 preview sends `nsfw_checker: false` by
  default, the default KIE documents and every other KIE video model with
  the setting already sends. 0.3.1 sent `true`; pass `nsfw_checker: true` to
  keep KIE's content filter on.
- KIE Seedance 2.5 keeps generating audio by default. apicity 0.19.0 now
  defaults `generate_audio` to `false`, but Videobook still sends `true`
  unless a request turns audio off.
- MachGen estimates follow the 0.19.0 pricebook. A MiniMax H3 run with a
  first and a last frame is priced at the image-to-video rate ($0.035 per
  second at 480p instead of $0.05), and Wan 3.0 references that include a
  video add the reference video's seconds to the output's.
- KIE OmniHuman 2.0 generations turn KIE's watermark off by default
  (`enable_watermark: false`); pass `enable_watermark: true` to keep it.
  OmniHuman 2.0 videos generated with 0.3.1 carry the watermark. OmniHuman
  1.5 has no watermark option.

### Fixed

- A catalog model the installed apicity packages cannot resolve no longer
  fails the whole model listing, which left every book looking empty on
  load. The listing skips that model and logs a `model-unresolvable`
  warning naming it.
- Queued KIE OmniHuman 1.5 and 2.0 generations pass their driving audio's
  length to the cost estimate, so the KIE paygate estimate is bounded and the
  usage row is priced.
- Queued KIE HappyHorse video edit and Kling 3.0 motion control generations
  pass their source video's length, and Volcengine lip sync passes its audio's
  length, so their paygate estimates and usage rows are priced too.
  `estimate_cost` now prices Volcengine lip sync from the audio, whose length
  the output follows, instead of the source video.
- The usage counter groups each catalog generation under its catalog media.
  34 KIE and fal models, among them OmniHuman, the HeyGen digital twins, the
  Gemini and ElevenLabs speech models and the Bria image models, were counted
  as analysis, and fal Wan 2.7 image edit as video.
- KIE Suno music and sound generations now reach the usage counter as audio,
  priced at KIE's flat rate per generation: $0.06 for music and $0.0125 for
  sounds. Their status polls settle the row: a lyrics-only result stays
  pending, and a failed generation is not counted as spend.
- KIE generations stay pending in the usage counter until their task
  settles. A queuing or generating KIE task, or a Veo task that is still
  generating, was counted as settled spend at its first status poll, and a
  Veo generation that failed while generating (`successFlag` 3) was counted
  as completed spend.
- A Veo generation that fails while generating now fails with KIE's error
  message at the next status poll. It was treated as still processing and
  polled until the pending-task timeout.

## [0.3.1] - 2026-10-25

### Added

- KIE Kling 4.0 reference-to-video and keyframe-to-video, 3 to 30 seconds at
  720p or 1080p. Reference-to-video takes up to ten images and five videos,
  and generates from the prompt alone when none are connected. Keyframe-to-video
  takes a first frame, up to eight middle keyframes and a last frame, as many
  as the duration allows. Prompts name connected media the way Kling 4.0 does:
  `@image_1`, `@video_1`, `@first_frame`, `@keyframe_1` and `@last_frame`.
- KIE PixVerse V6 Max text-to-video and image-to-video, 1 to 15 seconds at
  360p to 1080p, with optional generated audio and a seed. Image-to-video
  follows the image's aspect ratio.
- KIE OmniHuman 2.0, which animates one image to a driving audio track at 720p
  for as long as the audio runs, with an optional prompt of up to 300
  characters. KIE's watermark stays on by default (`enable_watermark`).
- The KIE Grok Imagine Video 1.5 preview, the KIE Grok Imagine endpoint that
  takes first and last frames, a loop image (`loop_url`) and up to four timed
  `keyframes`. It shares the Grok Imagine Video 1.5 image-to-video frontier
  ranking. Kling 4.0, PixVerse V6 Max and OmniHuman 2.0 are on no top-10 board
  and appear in the unranked group.

### Changed

- Upgrade all `@apicity/*` dependencies to 0.18.1, which prices the new KIE
  models. Its endpoint catalog now lists fal `v1.queue.status` and
  `v1.queue.result`, with the other fal SDK methods written as method
  shorthand, so `apicity har report` from `@apicity/cli` 0.18.1 can resolve the
  fal polling captures Videobook writes. The requests sent to fal are
  unchanged.
- Image and video models default to a 12-second duration (or the nearest
  allowed length), a 9:16 aspect ratio and their highest resolution, quality
  and bitrate. Each notebook remembers the last duration, aspect ratio,
  resolution and quality a cell used, and applies them to new cells and model
  switches. Goals saved before this change keep their 2K scene; new goals use
  4K.
- On desktop, Settings shows AI providers in one column and accounts, storage
  and diagnostics in another; on phones the columns stack behind section jump
  buttons. The chat input stays a plain bar on Settings.
- The Library opens from an Assets button in the notebook toolbar instead of
  the header, and Arrange is renamed Clean.
- Library browsing pages assets before building their rows and no longer runs
  ffprobe while listing; proxy checks and duration backfills run as background
  jobs.
- A Post can take its published link without being saved to iPhone or Dropbox
  first.

### Fixed

- HAR captures of KIE's nested Veo and Suno SDK calls are named by their
  apicity catalog dot paths, such as `api.v1.veo.generate` and
  `api.v1.generate.sounds`, instead of their SDK paths, so `apicity har report`
  resolves them. Sub-provider prefixes that are URL segments stay:
  `kie.claude.post.v1.messages` is named `claude.v1.messages`.
- A generation that fails before reaching its provider, such as a request the
  schema refuses, is captured under the provider's catalog endpoint, and fal,
  Alibaba and KIE file uploads are captured as `storage.upload.initiate`,
  `api.v1.uploads` and `api.fileStreamUpload`, so `apicity har report` resolves
  them.
- A notebook generation whose provider fails after accepting the request now
  marks its plan failed with the provider error. `list_notebook_generation_plans`
  and the Jobs screen kept reporting such plans as awaiting output.
- v3 goals saved with a 2K scene load again and keep that resolution when they
  are edited, approved or retried.
- Image subject edits check the provider key before uploading the source image,
  so a missing or placeholder key no longer sends the image to a public file
  host for a request that cannot run.
- Settings loads when the page opens on it, or when it opens before the MCP
  connection is ready.
- The multyculty workflow and video poster recovery tests no longer time out on
  loaded hosts, and the chat-composer browser test no longer reads the runner's
  `.env` or provider keys and matches the ranked model picker.

## [0.3.0] - 2026-10-24

### Added

- Opt-in local provider HAR diagnostics with Settings, MCP and CLI controls, concurrent book attribution and retention limits.
  Captured SDK calls are named by their apicity catalog dot path, such as
  `api.v1.jobs.createTask`, so `apicity har report` attributes them to their
  endpoints.
- The Request payload panel of a queued, generating or failed cell downloads
  the attempt's scrubbed captures as one HAR file, or shows "Capture off" with
  a link to Settings. `inspect_generation_request` reports whether an asset has
  a capture, with its path and outcome; the new `get_generation_har` tool
  returns the HAR for an asset or attempt id.
- `videobook har list` and `videobook har export --out <dir|file.tar.gz>`,
  both with `--since`, `--failures` and `--provider`. Export re-runs the
  `@apicity/har` scrubber on every capture and refuses, naming the file, when
  scrubbing would change it. Otherwise it writes the captures with an index
  and a manifest and prints the `apicity har report` hand-off.

### Changed

- Upgrade all Apicity dependencies to 0.18.0.

## [0.2.5] - 2026-10-24

### Added

- Thirteen fal video endpoints: Kling 4 text, frame, reference and editing;
  HeyGen Video text, image and reference generation; HeyGen Avatar 3/4/5
  stock digital twins, Avatar 4 image animation, and Video Agent v2/v3.
- HeyGen Video text and reference models appear in the ranked pickers.
  Kling 4 appears in the unranked group. Digital twins accept spoken scripts
  with stock avatar and voice defaults; Avatar 4 image animation defaults to Ivy.

### Changed

- Upgrade all Apicity packages to 0.17.1 and refresh generated model documentation.

## [0.2.4] - 2026-10-23

### Added

- Image and video model pickers show frontier rankings from the offline
  `@apicity/cost` snapshot, with rank, Elo and price for the selected operation.
  Other models follow in their existing order; unconfigured providers are
  marked unavailable. Saved selections and default models stay unchanged.

- MachGen as a video provider, with six models: MiniMax H3, Seedance
  2.5, Seedance 2.0, Wan 3.0 and HappyHorse 1.1 for text, frame and
  reference video, and Grok Imagine Video 1.5 for image-to-video. Each
  model offers its own resolutions, durations and aspect ratios, and
  cost estimates come from the `@apicity/cost` MachGen per-second rates.
  Wan 3.0 always sends MachGen's documented adaptive, 30 fps, with-audio
  config. Generations run as provider tasks: Videobook polls MachGen and
  downloads the finished video with the API key.
- `MACHGEN_API_KEY` is a managed key. `videobook config`, 1Password
  resolution and the provider keys panel include it. Without it, MachGen
  generations stop with "MACHGEN_API_KEY environment variable is not set"
  before an asset is created, and pending MachGen tasks wait unpolled.
- Seedance 2.5 Draft Complete (`kie:bytedance/seedance-2-5-draft`)
  renders the 1080p final of a 480p Seedance 2.5 draft from the draft's
  Kie task id. A draft rendered in the same book supplies the billed
  seconds and reference video seconds for the estimate. The Kie Seedance
  2.5 model gains the matching `draft` option.

### Changed

- Upgrade all application `@apicity/*` dependencies to 0.17.0 and add
  `@apicity/machgen`.
- Kie Seedance 2.5 estimates use the 2026-10-22 rates, for example
  $0.79 per second at 1080p without a reference video, up from $0.57.

## [0.2.3] - 2026-10-21

### Added

- Fal FLUX 3 Max text-to-video, image-to-video, and keyframes-to-video,
  with generated audio and resolution-tiered per-second cost estimates.
- Bria Fibo 2 text-to-image with structured VGL prompts, and Fibo 2 Edit
  for one to four reference images, including the image editor.
- H3 Max Reframe Video, which outpaints a source video to a target aspect
  ratio at 480p, 768p, or 1080p while keeping its audio and timing.
  Priced from fal's historical average because the request does not fix
  the billed duration.

### Changed

- Upgrade all application `@apicity/*` dependencies to 0.16.3.
- Windows x64 is supported. The release check runs the pack-and-install
  smoke on Windows and blocks the release when it fails. Stopping
  `videobook serve` from another process still ends it without a clean
  shutdown, because Windows has no SIGTERM, and the next start replaces
  the lock file.
- Dynamic fal requests are priced from fal's historical average when
  `FAL_ADMIN_API_KEY` is set. Without the key, and for the two Seedance
  formula gaps, the estimate stays at the local $0.

## [0.2.2] - 2026-10-21

### Added

- KIE FLUX 3 Klein text-to-image and image editing, with 1K defaults,
  up to ten edit references, and resolution-aware per-image cost estimates.
- FLUX 3 Klein Edit in the image editor for whole-image and region edits.

### Changed

- Upgrade all application `@apicity/*` dependencies to 0.16.2.

### Fixed

- Accept npm 12 workspace pack results in the installed-package smoke gate.

## [0.2.1] - 2026-10-20

### Changed

- Upgrade to videobook-engine 5.7.1 with official DoltLite 0.51.1 for
  concurrency, reopened-catalog allocation, schema-conflict recovery, and
  ignored AUTOINCREMENT sequence fixes. Existing 0.50.9 books retain their
  format and engine schema.

## [0.2.0] - 2026-10-19

### Added

- `videobook config` lists where every provider key comes from, with secret
  values masked; `config get`, `config set` and `config unset` edit the
  data-home `.env` atomically.
- 1Password support: `op://` references in the environment or `.env` resolve
  through the 1Password CLI when a server starts, and
  `videobook setup 1password --op-vault <vault>` reads every key from a vault
  whose items are named after the keys. `videobook doctor` reports the setup
  and which keys 1Password supplied.
- `VIDEOBOOK_YTDLP_PATH` selects the yt-dlp binary.
- `list_jobs` accepts `job_keys`, the `job_id` strings other tools return.

### Changed

- ffprobe now comes from `@ffprobe-installer/ffprobe`, which installs one
  native build for the current platform instead of `ffprobe-static`'s builds
  for every platform. Apple Silicon and Linux arm64 get a bundled ffprobe, and
  the install is about 300 MB smaller. When npm skips the package's chmod
  script, videobook marks the binary executable itself.
- The npm page no longer links to the private source repository, which
  anonymous visitors cannot open; its homepage is the npm package page.
- The README states that Windows is not supported yet, and why, instead of
  calling it untested.

### Fixed

- Downloading videos from URLs works when npm blocked the yt-dlp download:
  videobook falls back to `yt-dlp` on `PATH`, passes yt-dlp the resolved
  ffmpeg so format merges work, and fails with install instructions when no
  yt-dlp exists. `videobook doctor` shows which yt-dlp is used.
- `videobook run` waits for queued jobs on an already running server too,
  instead of returning while the job runs, and reports how the job ended.

## [0.1.0] - 2026-10-19

### Added

- `videobook` command-line interface: `serve` runs the MCP server with the
  bundled web UI (or `--headless` for MCP and API only), `mcp` serves MCP over
  stdio for agent hosts, `run` and `tools` call MCP tools from the shell,
  `gc-books` reclaims catalog storage, and `doctor` checks the local
  environment.
- Installed data defaults to `~/.videobook`, overridable with `VIDEOBOOK_HOME`.
