# Lyric music videos

Videobook makes beat-locked lyric videos from a song, its lyrics and footage
that is already in a book. Every sung word appears on screen at the moment it
is sung, every lyric line gets a graphic that explains it, and every cut lands
on a beat. Two agent tools do the work: `analyze_song` measures the song, and
`lyric_video` holds a storyboard, checks it and renders it. Existing tools
pick the footage and finish the video.

The method and the renderer come from [Claudia](https://github.com/anabologyco-maker/claudia-bot),
an open toolkit by anabology (MIT licence). Videobook ports Claudia's song
analysis and storyboard rules to TypeScript and runs Claudia's lyric engine
unchanged, at commit `56dabc8`, inside a Remotion render. The engine's
[device catalogue](https://github.com/anabologyco-maker/claudia-bot/blob/56dabc8534071cdddc701dca84246db2f094388b/engine/DEVICES.md)
describes every lyric mode, graphic and transition it draws; Videobook ships
the same file as [`server/src/remotion/public/lyric-engine/DEVICES.md`](../server/src/remotion/public/lyric-engine/DEVICES.md).

This guide follows one 30-second song, "Night Market", from a song file to a
posted video. Every command runs through `videobook run`; an MCP agent calls
the same tools with the same arguments.

## What you need

- **A song**: an audio file. Videobook takes the lyrics' timing from the vocal,
  so use the final mix.
- **The lyric sheet**: the words as they are sung, in a markdown file.
- **A display sheet** (optional): the words as they should be read on screen.
- **Footage**: video clips or stills already in the book.
- **`ELEVENLABS_API_KEY`**: stem separation and the lyric alignment use
  ElevenLabs. Without the key `analyze_song` measures the beats from the mix but
  times no words, and `lyric_video` refuses an analysis with no timed words.
- **`OPENAI_API_KEY`** (optional): for `analyze_video` and `watch_video`.

| Step | Cost |
|---|---|
| Upload the song and the clips | Videobook's usual upload processing, which transcribes the song and each clip on your provider keys |
| `analyze_song op=run` | ElevenLabs stem separation, billed in credits with no published price (about 26.5 credits a second of song in one measurement, so the usage row is unpriced); forced alignment, 0.20 USD an hour of song; the optional sung check, 0.20 USD an hour. Each is paid once and cached |
| Every other `analyze_song` op | Free |
| Every `lyric_video` op, the render included | Free: the engine runs on your machine |
| `contact_sheet`, `search_moments` | Free and local |
| `analyze_video` | OpenAI vision, about 0.04 to 0.08 USD a video |
| `watch_video` | OpenAI GPT-Live, 0.07 USD a minute of session |

## The flow

1. Write the lyric sheet and, if you want one, the display sheet.
2. Put the song, its sheets and the footage in a book.
3. Analyse the song: stems, word times, beats, bars, sections and hits.
   Check it by ear and by eye, and correct it by hand.
4. Draft the storyboard: shots cut on beats, each lyric line typed.
5. Choose footage for each shot.
6. Give each lyric line a type mode and an explaining graphic.
7. Audit, check and render.
8. Review the video, then watermark and post it.

## 1. Write the lyric sheet and the display sheet

### The lyric sheet: what is sung

The lyric sheet is the text the aligner listens for, so it must match the
vocal word for word.

```markdown
[Verse]
neon on the water
sawasdee krub my friend

[Chorus]
dance until the morning light
dance until the morning light
```

- One line per sung line. Blank lines are ignored.
- Section tags in square brackets on their own line: `[Intro]`, `[Verse]`,
  `[Pre-Chorus]`, `[Chorus]`, `[Post-Chorus]`, `[Hook]`, `[Bridge]`,
  `[Break]`, `[Drop]`, `[Instrumental]`, `[Outro]`. They name the sections; a
  tag with any other word is skipped.
- Spell numbers and symbols the way they are sung: `twenty five percent`, not
  `25%`. `analyze_song` refuses a sheet with digits or symbols before anything
  is paid, and suggests the spelled-out line.
- Write a word that is spelled out when sung as separate letters (`A G I`),
  and a word in capitals that is sung as a word in lower case.
- Write the sung words in Latin script. A line sung in another language goes
  in romanised (`sawasdee krub`), and the display sheet shows its own script.
- Leave out ad-libs and backing vocals you do not want timed: only sheet lines
  are drawn.

Lines count from 0 in every result and argument: line 0 is `neon on the water`.

### The display sheet: what is read

The display sheet sets what appears on screen, token by token. It has the same
lyric lines as the lyric sheet, in the same order; tags and blank lines are
ignored.

```markdown
[Verse]
neon on the *water*
สวัสดีครับ|2 my friend

[Chorus]
dance until the *morning* light
เต้นจนฟ้าสาง|5
```

| Token | Shows | Uses up |
|---|---|---|
| `water` | the word | one sung word; a token with no letter or digit, such as `—`, uses none |
| `TEXT|n` | `TEXT` as one token, on screen from the first of the n words to the last | n sung words |
| `TEXT|0` | `TEXT`, riding on the next token's time | no sung word |
| `*water*` | the word in the accent colour | as above |
| `~water~` | the word struck through | as above |
| `_water_` | the word in the mono face | as above |

Each display line must use up exactly its lyric line's sung words, or
`analyze_song` refuses the sheet before anything is paid and names the line.
In the example, `สวัสดีครับ|2` shows the Thai greeting over the two sung words
`sawasdee krub`, and `เต้นจนฟ้าสาง|5` shows the last line as one Thai token
over all five sung words. Without a display sheet the lyric sheet's own lines
are shown.

The lyric font is Space Grotesk. When the display holds characters it lacks,
the render adds Noto Sans Thai for Thai and Montserrat for Cyrillic. Only the
lyric gets that fallback, so keep the text of graphics in Latin script.

## 2. Put the song, its sheets and the footage in a book

Create a book and keep its id. The CLI prints each result as JSON; the
examples below keep the ids in shell variables.

```bash
videobook run create_book name=night-market
BOOK=01a298dc-884c-713f-8301-8d7cb33e4534   # bookId printed above
```

Upload the song, the two sheets and the clips from the folder that holds them.
A `.md` file becomes a script asset, and each upload prints its `artifactId`.

```bash
videobook run upload_file book_id=$BOOK filename=night-market.wav --base64 data=night-market.wav
videobook run upload_file book_id=$BOOK filename=lyrics.md --base64 data=lyrics.md
videobook run upload_file book_id=$BOOK filename=display.md --base64 data=display.md
videobook run upload_file book_id=$BOOK filename=harbour-walk.mp4 --base64 data=harbour-walk.mp4
videobook run upload_file book_id=$BOOK filename=market-stalls.mp4 --base64 data=market-stalls.mp4
videobook run upload_file book_id=$BOOK filename=neon-signs.mp4 --base64 data=neon-signs.mp4
SONG=01a298dc-a84d-711e-9370-af76209c5059       # artifactId of night-market.wav
LYRICS=01a298dc-bd71-7799-b86d-07e105fa4eb9     # lyrics.md
DISPLAY_SHEET=01a298dc-c241-720c-afa9-b936ba88103f   # display.md
HARBOUR=01a298dc-c84a-72aa-af44-87f6202a634e    # harbour-walk.mp4
MARKET=01a298dc-dfb4-71bf-8ba7-da7171e9b8f0     # market-stalls.mp4
NEON=01a298dc-f0d8-723d-ba12-45849427a2de       # neon-signs.mp4
```

`upload_file` places no cell. Put the song on the grid, so the rendered video
lands in the cell beside it:

```bash
videobook run list_notebooks book_id=$BOOK
NOTEBOOK=01a298dc-8e93-726d-8ace-abbc284c8c14   # id of the Main notebook
videobook run create_notebook_cell book_id=$BOOK notebook_id=$NOTEBOOK cell="{\"type\":\"audio\",\"slot\":{\"row\":0,\"column\":0},\"output_artifact_id\":\"$SONG\"}"
```

The song is now `@a1`. `lyric_video` accepts `@a1` as well as the asset id;
`analyze_song` takes the asset id.

## 3. Analyse the song

```bash
videobook run analyze_song op=run book_id=$BOOK asset_id=$SONG lyrics_asset_id=$LYRICS display_asset_id=$DISPLAY_SHEET
```

The first run:

1. Separates the song into six stems with ElevenLabs (drums, bass, vocals,
   other, piano and guitar), each saved as its own audio asset. The stems are
   MP3s that start 25 ms late; the delay is measured and removed.
2. Aligns the lyric sheet to the vocal stem with ElevenLabs forced alignment.
3. Builds a beat map from the drum stem. The tempo may drift: each beat has its
   own time. Bars come from a kick vote, sections from the sheet's tags, and
   kick, snare, hat, impact, riser and fill times from the stems.

It waits up to 240 s and returns a summary, here shortened:

```json
{
  "status": "completed",
  "revision": 0,
  "duration": 30,
  "mode": "stems",
  "low_confidence": false,
  "tempo": { "bpm": 121.599, "start": 120.24, "end": 120.24, "range": [115.94, 125.6] },
  "bars": { "phase": 2, "method": "kick", "kick_vote": 2, "vote_share": 1, "count": 15 },
  "beats": 61,
  "sections": [
    { "name": "verse1", "t0": 0, "t1": 10.96, "bar0": -1, "bar1": 4, "source": "lyrics-tag" },
    { "name": "break1", "t0": 10.96, "t1": 14.93, "bar0": 5, "bar1": 6, "source": "heuristic", "unconfirmed": true },
    { "name": "chorus1", "t0": 14.93, "t1": 22.848, "bar0": 7, "bar1": 10, "source": "lyrics-tag" },
    { "name": "outro", "t0": 22.848, "t1": 30, "bar0": 11, "bar1": 14, "source": "heuristic", "unconfirmed": true }
  ],
  "words": { "count": 18, "timed": 18, "interpolated": 0, "lines": 4, "gaps": 3, "min_conf": 0.387, "mean_conf": 0.5 },
  "ear_check": [],
  "hits": { "kick": 59, "snare": 30, "hat": 34, "impacts": 3, "risers": 1, "fills": 3, "vocal_entries": 4 },
  "cost_usd": null,
  "paid": ["stem separation", "forced alignment"],
  "unpriced": ["stem separation"],
  "priced_usd": 0.001667
}
```

A longer song may still be in the queue or running after 240 s: the result
then says `"status": "queued"` or `"running"` with its `job_id`, and `op=get`
reads the summary once it is done.

- `mode` is `stems`, or `mix` when there are no stems; a mix analysis is
  `low_confidence` and has no kick, snare or hat lists.
- `cost_usd` is `null` when a part of the run has no price (stem separation);
  `priced_usd` sums the rest.
- `revision` counts hand corrections. Every correction names the revision it
  replaces.

Running it again costs nothing while the song, its stems, its sheets and its
corrections are unchanged: the result says `"status": "cached"`. `force=true`
analyses again and still reuses the stems and the alignment already paid for.
After you change a sheet, rewrite its script and run again; `lyric_video`
refuses an analysis made from an older sheet:

```bash
videobook run rewrite_script book_id=$BOOK asset_id=$LYRICS --file content=lyrics.md
videobook run analyze_song op=run book_id=$BOOK asset_id=$SONG
```

A run without sheet arguments keeps the sheets of the last run, and
`display_asset_id=null` drops one; an unchanged lyric text reuses its
alignment.

To use stems you already have, name their audio assets. The drum stem drives
the beats and the hits, the vocal stem the alignment, and bass and other the
envelopes. A first run lists the stems it saved under `stems` in its summary:

```bash
DRUMS=01a298dd-5e07-7188-8c42-0c08f57055e1    # stems.drums from the summary
BASS=01a298dd-5a7b-746a-8954-0429aa980b9a     # stems.bass
VOCALS=01a298dd-5c03-7078-9e82-211d799531b9   # stems.vocals
OTHER=01a298dd-5d55-761e-8d88-9869ccfa7cfc    # stems.other
cat > stems.json <<EOF
{"drums": "$DRUMS", "bass": "$BASS", "vocals": "$VOCALS", "other": "$OTHER"}
EOF
videobook run analyze_song op=run book_id=$BOOK asset_id=$SONG --file stems=stems.json
```

`check_sung=true` also transcribes the vocal and lists in `sung_check` the
lines where the take sings other words than the sheet, for a song whose singer
did not follow the lyrics.

### Read the ear-check list

`ear_check` ranks the lines worth checking by ear, most urgent first, at most
20 of them. Each item names the `line`, its `text`, the `kinds` of problem,
whether it is `urgent`, the span to listen to (`t0` to `t1`) and the messages.

| Kind | Means | Urgent |
|---|---|---|
| `letters` | the sheet line has no letters to align | yes |
| `missing` | a word or a whole line got no time | yes |
| `order` | a word starts before the word sung before it | yes |
| `gap` | more than 1 s of silence inside a line: a delay throw or an ad-lib taken as a word? | yes |
| `length` | a word lasts more than 1.2 s | yes |
| `lowconf` | words the aligner placed with a low score, or interpolated | no |

The aligner's score is not a probability: correct words score 0.28 to 0.70, so
a `lowconf` item alone is a hint, not a fault. Listen to the vocal stem over
each urgent span (the stems are audio assets in the book), and fix what is
wrong with `fix_words`.

### Read the beat strip

```bash
videobook run analyze_song op=get book_id=$BOOK asset_id=$SONG picture=true start=0 end=20 --out beat-strip.png
```

The picture shows, from the top: bar numbers, the sections, the envelopes of
the mix, drums, bass, other and vocals, the kick, snare and hat times, a box
for each sung word, and seconds. Faint vertical lines are beats; bright ones
are downbeats.

- Bar lines should fall on the strongest kicks. If they fall a beat late or
  early, the bar phase is wrong. `bars.vote_share` below 1 says the kick vote
  was split.
- `low_confidence` true, or a low `snapped_share` (the share of beats that sit
  on a drum onset), says the beat map is a guess: speech, silence, noise or a
  song with no drums.
- Word boxes should sit on bumps of the vocal envelope.
- A tempo of half or double the song's (or two thirds) shows as beats that are
  twice as far apart, or twice as dense, as the kicks.

`op=get` with `include='["beats","downbeats","words","display"]'` returns the
raw lists between `start` and `end`. It also reports `stale` (what changed
since the analysis) and `next_run` (what the next run would pay for).

### Correct the analysis by hand

Corrections are free, are kept on the song, and survive every later run. Each
names `expected_revision`, the `revision` of the last result, and refuses when
redoing the analysis would pay for something or lose the word times, as when
the song or its lyric sheet changed since the analysis: run first in that
case.

```bash
videobook run analyze_song op=set_bars book_id=$BOOK asset_id=$SONG expected_revision=0 phase=1
videobook run analyze_song op=set_bars book_id=$BOOK asset_id=$SONG expected_revision=1 phase=null
videobook run analyze_song op=fix_words book_id=$BOOK asset_id=$SONG expected_revision=2 word=4 t0=7.52 note="sawasdee starts on the breath"
videobook run analyze_song op=fix_words book_id=$BOOK asset_id=$SONG expected_revision=3 line=3 shift=-0.04
videobook run analyze_song op=fix_words book_id=$BOOK asset_id=$SONG expected_revision=4 line=3 clear=true
videobook run analyze_song op=set_sections book_id=$BOOK asset_id=$SONG expected_revision=5 sections='[{"name":"verse1","line":0},{"name":"drop1","bar":5},{"name":"chorus1","line":2},{"name":"outro","bar":11}]'
videobook run analyze_song op=fix_hits book_id=$BOOK asset_id=$SONG expected_revision=6 add_hits='[{"t":10.96,"strength":1}]' drop_hits='[6.98]'
```

- `set_bars phase` names the beat (0 to 3) that starts bar 0; `phase=null`
  follows the kick vote again. Pass `phase` on every `set_bars` call. Add
  `bpm_hint=120` or `tempo_range='[110,130]'` to fix a half, double or
  two-thirds tempo; left out, they keep their earlier values.
- `fix_words` moves a word by its index `i` (from `include='["words"]'`) with
  `t0` and `t1`, `t0` alone (keeping its length), `t1` alone or `shift`; or a
  whole line with `shift`, or with `t0` for its first word. `clear=true`
  removes the fixes of a word or a line. A fixed word is no longer flagged
  for its length or its score.
- `set_sections` replaces every section. Each starts at `t0` (seconds,
  snapped to a bar line), at `bar`, or at the first word of `line`; an intro
  is added from 0 when the first starts later. `sections=null` names them from
  the tags again.
- `fix_hits` adds impacts the detector missed or drops detected ones. Impacts
  less than 2 s apart merge into the stronger one, so an added impact replaces
  a weaker neighbour; a strength of 1 is the strongest.

## 4. Draft the storyboard

```bash
videobook run lyric_video op=draft book_id=$BOOK asset_id=$SONG
```

The draft cuts the song into shots on beats: at each section boundary, and
inside a section at the shot length its pace asks for, favouring downbeats and
the beats where lyric lines start. A cut that lands in a word at most 0.028 s
after it starts moves back onto the word's start. It is saved as revision 1 of the storyboard, a file
on the song asset whose history keeps every earlier storyboard. A shot reads:

```json
{"id": "s002", "t0": 2.9896, "t1": 5.4857, "section": "verse1", "lines": [0],
 "type": [{"line": 0, "mode": "coverline", "text": "neon on the water"}],
 "devices": [], "transition_in": "cut"}
```

`pace` sets the shot length:

| `pace` | Seconds a shot | Shots on a 3-minute test song |
|---|---|---|
| `quick` | about 4 to 7 | 41 |
| `studio` (default) | about 2.5 to 5 | 58 |
| `director` | Claudia's measured pace: about 1.3 in an intro, 1.6 in a verse, 2.7 in a chorus | 85 |

The storyboard is 1080x1920 at 30 fps unless `render` says otherwise. Draft
again with `expected_revision` to replace an existing storyboard;
`lyric_video op=get` reads the current one, its revision and the latest render.

The shot fields are the engine's ([DEVICES.md §2](../server/src/remotion/public/lyric-engine/DEVICES.md#2-the-shotsjson-fields-this-reads-architecture-45)),
plus a `source`. The ones that matter most:

| Field | Holds |
|---|---|
| `id`, `t0`, `t1` | the shot and its span in song seconds; shots tile the song |
| `section` | the section, which sets the look and the chrome's label |
| `type` | one entry per lyric line drawn in the shot (section 6) |
| `devices` | the explaining graphics and camera moves (section 6) |
| `source` | the footage (section 5) |
| `camera` | words such as `push`, `pull`, `pan left`, `pan right`, `tilt`, `orbit`, `static`, `locked` or `handheld`; `static` and `locked` also turn off the punch on each kick |
| `transition_in` | `cut` or one of the engine's transitions ([DEVICES.md §7](../server/src/remotion/public/lyric-engine/DEVICES.md#7-transitions-transition_in)) |
| `lead_on_screen`, `subject_uv` | the lead is in frame, and where: `[u, v, w, h]` in fractions of the footage's picture |
| `chrome`, `accent` | the corner chrome (`off`, `min`, `full`, `hud`) and the shot's accent colour |

## 5. Choose footage for each shot

A shot's `source` is one of:

- `{"kind": "video", "segments": [{"at": 2.9896, "artifactId": "...", "inSeconds": 0}]}`:
  footage from a video asset. `at` is song time, `inSeconds` is the time in the
  clip, and the first segment starts at the shot's `t0`. More segments, at
  rising times inside the shot, cut to other footage within the shot, such as
  on every beat of a drop. `crop: {"x", "y", "w", "h"}` takes part of the
  frame, in fractions of the source.
- `{"kind": "image", "artifactId": "..."}`: a still.
- `{"kind": "none"}`: a shot the engine draws in code, such as a title.

The clip must hold the whole segment: `inSeconds` plus the segment's length
must fit in the video, or the audit names the latest `inSeconds` that does.
Footage fills the frame, cropped at the edges that do not fit; `crop` picks
the part yourself.

Three tools find the moment for a shot:

```bash
videobook run contact_sheet book_id=$BOOK asset_id=$HARBOUR count=12 --out harbour-walk-sheet.png
videobook run analyze_video book_id=$BOOK asset_id=$HARBOUR
videobook run search_moments book_id=$BOOK query='{"text":"neon lights at night"}'
```

- `contact_sheet` returns one picture of the clip's frames, each labelled with
  its time; `start`, `end`, `interval` and `count` zoom in. Read `inSeconds`
  off it.
- `analyze_video` describes the clip's scenes, subjects and on-screen text with
  OpenAI vision, in the background. The book's search index reads the scene
  descriptions and tags, so `search_moments` then finds the clip's moments by
  what they show.
- `search_moments` searches the book's indexed moments by text. A hit names the
  asset (`artifactId`) and the moment (`location.range`, in ticks of its
  `timeBase`).

Follow the storyboard rules Claudia's films were cut by: one image per shot,
never the same frames on two shots unless they are one continuous moment, and
cuts that answer the music: faster in verses and drops, longer holds on sung
close-ups, stillness where the song breathes.

## 6. Give each line its type and an explaining graphic

### Lyric type

Each `type` entry draws one lyric line in a mode:

| Mode | Looks like | Use it for |
|---|---|---|
| `subtitle` | 46 px words on a baseline, low left; the sung word in the accent | long lines, quiet moments |
| `coverline` | an 84 px editorial lockup beside the subject, with a hairline and up to 3 micro rows | verse lines |
| `masthead` | one giant word at a time, hard cut on its time | payoff words, numbers, shouts |
| `stack` | the line as a column, one word per row | short punchy lines |
| `mass` | a wall of micro text with the sung line as a subtitle on top | a drop: declared illegibility |

The draft gives verses, pre-choruses, post-choruses, bridges and breaks
`coverline`, and everything else `subtitle`. An entry also takes `placement`
(`left`, `right`, `center`, `top`, `bottom`), `words` (`[a, b]`: only tokens a
to b of the line), `x`, `y`, `size`, `ink`, `at` and `until`;
[DEVICES.md §5](../server/src/remotion/public/lyric-engine/DEVICES.md#5-lyric-type-type)
lists them all. Claudia's type rules:

- A word appears at its aligned time, never snapped to a beat: the motion
  follows the beat, the word follows the voice. The engine draws every token
  at its time.
- One lyric block in a frame. A line keeps one mode and one position across
  cuts.
- The lyric is the biggest type in the frame and never under 40 px. The engine
  caps a graphic's type that would be bigger, with a warning, unless its
  params say `"is_line": true`.
- A sung line that no entry covers is still drawn, as a subtitle.

### Explaining graphics

Every lyric line gets a graphic that shows what it means, entering on the word
that names it. This is what makes the video more than animated lyrics. List
the engine's devices:

```bash
videobook run lyric_video op=devices book_id=$BOOK asset_id=$SONG
```

It returns 46 kinds, each with its aliases, its role (`hero`, `cv`, `micro`,
`camera` or `flash`), the timing keys it takes, its params with their defaults,
and an example to start from. The first call boots the engine once. Some kinds:

| To show | Use |
|---|---|
| a number, a claim, the stakes | `counter`, `gauge`, `chart`, `plot`, `sparkline`, `tally` |
| the interface a line is about | `terminal`, `ui.chat`, `ui.chatbar`, `ui.chip`, `flap`, `departures` |
| a label on something in frame | `cv.tag`, `cv.bracket`, `callout`, `leader`, `label`, `sheet` |
| a correction or an emphasis | `strike`, `redact`, `stamp`, `title.knockout`, `title.card` |
| the music itself | `voice`, `ecg`, `spark`, `ticker` |
| a camera move on a hit | `cam.punch`, `cam.impact`, `cam.shake`, `cam.whip`, `cam.snap`, `cam.ride` |

A device entry is `{"kind", "line", "key", "at", "until", "anchor", "params"}`:

- `line` ties the graphic to the lyric line it explains. The audit counts a
  device with a `line`, or an untagged one on the shot where the line starts.
  Camera moves (`cam.*`) never count.
- `key` says what times it: `W` a word, `B` the beat grid, `H` a sound in the
  hits, `F` a fixed song time, `T` the footage's own time.
- `at` and `until` are time specs: `{"word": [line, token]}` (a display token,
  both from 0), `{"line": n}`, `{"beats": k}` after the shot start,
  `{"bar": n}`, `{"hit": "kick"}`, `"shot.mid"` or a number of seconds
  ([DEVICES.md §3](../server/src/remotion/public/lyric-engine/DEVICES.md#3-timing-the-keys-w--b--h--f--t-and-the-time-grammar)).
- `anchor` places it: `{"slot": "top-right"}` (also `top-left`, `bottom-left`,
  `bottom-right`, `left`, `right`, `center`, or `auto`, away from the lead and
  the lyric), `{"uv": [u, v]}` (a point in the footage's picture, which
  follows the camera), `{"rect": [x, y, w, h]}` or `{"xy": [x, y]}` in screen
  pixels. Videobook detects nothing in footage: `"lead"`, `"a face"` and the
  other person labels use the shot's `subject_uv` and find nothing without it,
  and any other label, such as `{"box": "a phone"}`, finds nothing.
- `params` takes the device's own keys, as `devices` lists them. A wrong key
  draws the wrong thing silently, so start from the example.

To find the graphic for a line, Claudia asks, in order: does it claim a number
(a counter, a chart, a gauge), name an interface (draw it), point at an object
in frame (label it), describe a mechanism (a diagram), a place (a map) or the
stakes (a readout)? Is it a callback (take the earlier device one step
further)? Claudia's [storyboard guide](https://github.com/anabologyco-maker/claudia-bot/blob/56dabc8534071cdddc701dca84246db2f094388b/docs/40-storyboard.md)
and [motion-design guide](https://github.com/anabologyco-maker/claudia-bot/blob/56dabc8534071cdddc701dca84246db2f094388b/docs/70-motion-design.md)
have worked examples, line by line.

### Write it into the storyboard

`update` applies a list of edits, in order, against the storyboard revision.
If any edit is invalid, nothing is saved.

| Edit | Does |
|---|---|
| `{"op": "set_source", "shot", "source"}` | sets the shot's footage |
| `{"op": "set_shot", "shot", "fields"}` | sets shot fields; `null` removes one |
| `{"op": "add_device", "shot", "device", "index"?}` | adds a device, at the end unless `index` says where |
| `{"op": "replace_device", "shot", "index", "device"}` | replaces device `index` |
| `{"op": "remove_device", "shot", "index"}` | removes device `index` |

`update` also takes `document=` instead: a whole storyboard in the shape `get`
returns. The Night Market storyboard gets its footage, a cut on every beat of
the drop, a code-drawn title and a graphic for each line:

```bash
cat > edits.json <<EOF
[
  {"op": "set_source", "shot": "s001", "source": {"kind": "none"}},
  {"op": "add_device", "shot": "s001", "device": {"kind": "title.card", "key": "B", "anchor": {"slot": "top-left"}, "params": {"kicker": "NIGHT MARKET · 01", "title": "NIGHT MARKET", "sub": "a lyric video"}}},
  {"op": "set_source", "shot": "s002", "source": {"kind": "video", "segments": [{"at": 2.9896, "artifactId": "$HARBOUR", "inSeconds": 0}]}},
  {"op": "add_device", "shot": "s002", "device": {"kind": "cv.tag", "line": 0, "key": "W", "at": {"word": [0, 3]}, "anchor": {"uv": [0.5, 0.7]}, "params": {"dx": 120, "dy": -70, "rows": ["WATER · 0.94", "NEON · REFLECTED"]}}},
  {"op": "set_source", "shot": "s003", "source": {"kind": "video", "segments": [{"at": 5.4857, "artifactId": "$MARKET", "inSeconds": 2}]}},
  {"op": "add_device", "shot": "s003", "device": {"kind": "ui.chip", "line": 1, "key": "W", "at": {"word": [1, 0]}, "anchor": {"slot": "top-right"}, "params": {"text": "HELLO", "full": "HELLO · POLITE · THAI"}}},
  {"op": "set_source", "shot": "s004", "source": {"kind": "video", "segments": [{"at": 8.4753, "artifactId": "$NEON", "inSeconds": 0}]}},
  {"op": "set_source", "shot": "s005", "source": {"kind": "video", "segments": [
    {"at": 10.9598, "artifactId": "$HARBOUR", "inSeconds": 9},
    {"at": 11.459, "artifactId": "$MARKET", "inSeconds": 3},
    {"at": 11.9525, "artifactId": "$NEON", "inSeconds": 5},
    {"at": 12.4517, "artifactId": "$HARBOUR", "inSeconds": 11}
  ]}},
  {"op": "add_device", "shot": "s005", "device": {"kind": "ticker", "key": "B", "params": {"items": ["NIGHT MARKET", "OPEN LATE", "LIVE"]}}},
  {"op": "set_source", "shot": "s006", "source": {"kind": "video", "segments": [{"at": 12.9451, "artifactId": "$NEON", "inSeconds": 12}]}},
  {"op": "add_device", "shot": "s006", "device": {"kind": "voice", "key": "B", "anchor": {"slot": "bottom-right"}, "params": {"label": "DRUMS · STEM", "style": "bars"}}},
  {"op": "set_source", "shot": "s007", "source": {"kind": "video", "segments": [{"at": 14.9304, "artifactId": "$HARBOUR", "inSeconds": 6}]}},
  {"op": "set_shot", "shot": "s007", "fields": {"camera": "slow push"}},
  {"op": "add_device", "shot": "s007", "device": {"kind": "counter", "line": 2, "key": "W", "at": {"word": [2, 3]}, "anchor": {"slot": "top-right"}, "params": {"from": 6, "to": 0, "beats": 4, "format": "{v} H", "label": "TO SUNRISE", "size": 120}}},
  {"op": "set_source", "shot": "s008", "source": {"kind": "video", "segments": [{"at": 18.8952, "artifactId": "$MARKET", "inSeconds": 8}]}},
  {"op": "add_device", "shot": "s008", "device": {"kind": "arrow", "line": 3, "key": "W", "at": {"word": [3, 0]}, "anchor": {"slot": "right"}, "params": {"dir": "up", "label": "SUNRISE 06:12"}}},
  {"op": "set_source", "shot": "s009", "source": {"kind": "video", "segments": [{"at": 22.8484, "artifactId": "$NEON", "inSeconds": 10}]}},
  {"op": "add_device", "shot": "s009", "device": {"kind": "typed", "key": "B", "anchor": {"slot": "bottom-left"}, "params": {"rows": ["NIGHT MARKET · 2026", "FOOTAGE · OWN"]}}}
]
EOF
videobook run lyric_video op=update book_id=$BOOK asset_id=$SONG expected_revision=1 --file edits=edits.json
```

The shot times come from the draft: copy them from its result, and the beat
times inside a shot from `analyze_song op=get include='["beats"]'`.

## 7. Audit, check and render

### Audit

```bash
videobook run lyric_video op=audit book_id=$BOOK asset_id=$SONG
```

The audit reads the storyboard against the analysis, without drawing anything,
and returns each gate with the shots to fix and how:

| Gate | Passes when |
|---|---|
| `tile` | the shots cover the song from 0 to its end with no gap or overlap, in time order, with unique ids |
| `cuts` | every cut is within 0.03 s of a beat or downbeat |
| `words_typed` | every sung word starts in a shot whose `type` has an entry for its line |
| `graphics` | every lyric line has an explaining graphic (a code-drawn shot counts as one) |
| `todo` | no text still says `TODO`, `<...>` or `...`, or is a placeholder word such as `TEXT` |
| `sources` | every shot has a source, every asset exists and is the right kind, and every clip is long enough |

```json
{"gate": "graphics", "ok": false, "shots": ["s002"], "issues": [{"shots": ["s002"],
 "problem": "line 0 (\"neon on the water\") has no explaining graphic",
 "fix": "add a devices[] entry with \"line\": 0 to s002, where the line's first word starts (a cam.* move draws nothing)"}]}
```

A fresh draft fails `graphics` and `sources` by design. `warnings` flags a lead
on screen in less than 70 % or more than 85 % of the song, once any shot sets
`lead_on_screen`.

### Check

```bash
videobook run lyric_video op=check book_id=$BOOK asset_id=$SONG --out check.png
```

`check` boots the engine with the storyboard and draws only the frames it
needs: the middle of each shot, and the moment each sung token should be on
screen. It takes seconds, saves nothing in the book, and returns:

- `lyric_gate`: `13/13` when every sung token is drawn at its time, and
  `not_on_screen` for the ones that are not;
- `warnings` and `errors` from the engine: an unknown device kind, a word keyed
  outside its shot, a malformed param, a graphic's type bigger than the lyric,
  a shot with fewer than 3 layers at its middle frame;
- `missing_media` and `fonts_failed`;
- `shots`: the layers drawn at each shot's middle frame;
- a picture with one tile per shot, labelled with its id and time.

`ok` is true only when the gate passes and nothing else is reported. The
Night Market check found two things to fix:

```json
"warnings": [
  "s007: 'counter' sets 120 px type over a 46 px lyric → capped at 46 px (the lyric is the biggest type unless the device is the line: set params.is_line: true when it is)",
  "s001: 2 layers at its middle frame (1.50 s); a frame needs at least 3"
]
```

Every frame needs at least three ordered layers, such as footage, the lyric
and the chrome. A code-drawn shot with no lyric has only its graphic and the
chrome, so it needs a second device:

```bash
cat > fixes.json <<EOF
[
  {"op": "replace_device", "shot": "s007", "index": 0, "device": {"kind": "counter", "line": 2, "key": "W", "at": {"word": [2, 3]}, "anchor": {"slot": "top-right"}, "params": {"from": 6, "to": 0, "beats": 4, "format": "{v} H", "label": "TO SUNRISE", "size": 40}}},
  {"op": "add_device", "shot": "s001", "device": {"kind": "marks", "key": "B", "params": {"style": "ruler"}}}
]
EOF
videobook run lyric_video op=update book_id=$BOOK asset_id=$SONG expected_revision=2 --file edits=fixes.json
videobook run lyric_video op=check book_id=$BOOK asset_id=$SONG --out check.png
```

### Render

```bash
videobook run lyric_video op=render book_id=$BOOK asset_id=$SONG expected_revision=3
videobook run lyric_video op=status book_id=$BOOK asset_id=$SONG
```

`render` queues the video and returns at once with its `request_id` and
`"status": "queued"`; `expected_revision` makes it refuse a storyboard that
has changed since you checked it. The job:

1. stages the engine's data and the footage as frame sequences;
2. draws every frame in chunks of 240, with a fresh browser for each chunk;
3. checks that no media is missing and every sung token was drawn;
4. encodes an H.264 master with the song (BT.709, CRF 16) and reads it back
   with ffprobe: codec, colour tags, size, frame count, duration and audio;
5. counts flashes: more than 3 in any second fails;
6. saves the video and places it in a cell beside the song.

`status` reports the `stage` (`staging`, `frames`, `encoding`, `checking`,
`saving`), the
`frames_done` and `frames_total`, and `seconds_left` after each chunk. On the
test server, the 30-second Night Market song took about three minutes at
1080x1920. Once completed:

```json
{"status": "completed", "address": "@a2", "result": {"draft": false, "failures": [], "lyric_gate": "13/13",
 "missing_media": [], "encode_verified": true, "flashes": 4, "worst_flashes_per_second": 1,
 "frames": 900, "frames_drawn": 900, "frames_reused": 0, "duration": 30}}
```

The first video goes into a new cell beside the song, here `@a2`. A later
render replaces the video in that cell and keeps the earlier ones as its
versions. `render` is refused when the notebook has no empty cell for the
first video; when no notebook holds the song, the video is saved without a
cell and the result carries a `warning`.

- A failed check fails the render and names it. `allow_failed=true` keeps the
  video anyway, labelled a draft, with the failures listed.
- `size` and `fps` change this render only. A half-size preview draws faster:

  ```bash
  videobook run lyric_video op=render book_id=$BOOK asset_id=$SONG expected_revision=3 size='{"width":540,"height":960}' request_id=night-market-preview
  videobook run lyric_video op=status book_id=$BOOK asset_id=$SONG request_id=night-market-preview
  ```

- Drawn frames stay with the song until the video is saved. After a failure,
  a cancel or a restart, call `render` again, with the same `request_id` to
  continue the same render, and only the missing frames are drawn. A change
  to the storyboard, the analysis, the footage, the size or the frame rate
  draws every frame again and needs a new `request_id` (a render without one
  gets a new id): the same id with other inputs is refused.
- The output keeps `lyric-video.json` (the storyboard as drawn) and
  `lyric-video-checks.json` (every check, and the frame on which each token
  first appears).

`draft`, `audit`, `check` and `render` refuse while the analysis is missing,
has no timed words or is stale, and name the `analyze_song` call to make.

## 8. Review, watermark and post

Look at the video before anyone else does:

```bash
VIDEO=01a298e0-70bc-77bb-ae98-8d0a1871c92c   # output_asset_id from status
videobook run contact_sheet book_id=$BOOK asset_id=$VIDEO count=24 --out video-sheet.png
videobook run watch_video book_id=$BOOK asset_id=$VIDEO question="Do the lyrics appear as they are sung, and does anything flicker or look broken?"
```

`watch_video` plays the video with its sound to OpenAI's GPT-Live once and
returns its spoken answer, for up to 180 s of video (`start` and `end` pick
a part of a longer one). It keeps time loosely, so treat a verdict on timing
as an opinion and check it on the contact sheet. To change something, edit the
storyboard and render again.

Then burn the handle in, and post or save the video:

```bash
videobook run apply_watermark book_id=$BOOK asset_id=$VIDEO handle=nightmarket
videobook run post book_id=$BOOK to=draft asset_id=$VIDEO text="Night Market, a lyric video"
```

`apply_watermark` changes the video in place. `post` with `to=draft` saves a
Post beside the video; `to=x` publishes it, `to=icloud` saves it for the
phones and `to=download` returns links ([posts and results](posts.md)).

## Rules the tools enforce

| Rule | Enforced by |
|---|---|
| Every cut within 0.03 s of a beat | the draft makes them so; the `cuts` gate of `audit` |
| Every sung word typed in the shot where it starts | the `words_typed` gate |
| One explaining graphic per lyric line | the `graphics` gate |
| Every sung token on screen at its aligned time | the lyric gate of `check` and `render`; a render fails below N of N |
| No missing media | `check`, and `render` fails |
| At least 3 layers in every frame | a `check` warning |
| The lyric is the biggest type | the engine caps a graphic's type, with a warning |
| At most 3 flashes in any second | `render` fails |
| A verified BT.709 H.264 master | `render` fails when the ffprobe read-back disagrees |
| A storyboard drawn from the current analysis | `draft`, `audit`, `check` and `render` refuse a stale one |

## Known limits

- **Sung lyrics in Latin script.** The aligner's words are Latin-script words;
  romanise a line sung in another language, and show its own script through
  the display sheet. Display text in Thai and Cyrillic gets a font; graphics'
  text does not.
- **Tempo.** Tempo changes of more than 4 % within a song are not followed.
  A song of 25 s or less gets one constant-tempo grid fitted to the mix, as in
  Claudia, so a short song whose tempo drifts can put a cut a frame or two off
  its beat.
- **No depth and no detection.** There are no depth maps, so stills get the
  plain push and the treatments that need no depth map, and no detected boxes
  or mattes: anchor graphics with `uv`, `rect` or a `slot`, and give a lead
  shot `subject_uv`.
- **Length.** `analyze_song` measures songs up to 20 minutes. A longer song
  fails after its stems are separated, so cut it first.
- **Sheet lines only.** Ad-lib lines are not drawn unless they are in the
  sheets.
- **ElevenLabs stems.** Beats and bars from them match Claudia's own stems,
  but their snare and hat lists differ somewhat.
- **The aligner's confidence is uncalibrated**, so the ear check ranks by gaps,
  lengths and order instead.
- **Stem separation is unpriced**: ElevenLabs bills it in credits, about 26.5
  a second of song in one measurement, so a 3-minute song uses about 4,800.
- **Disk.** Drawn frames, about 0.3 MB each at 1080x1920, stay with the song
  until the video is saved, and staged footage takes more while a render
  runs.
- **Footage already in the book.** Generated takes and lip-synced shots are not
  part of this feature yet.
- **Agent tools only.** There is no editor screen for the storyboard.

## Credits

The song analysis, the storyboard rules and the lyric engine are the work of
anabology in [Claudia](https://github.com/anabologyco-maker/claudia-bot), MIT
licence, copyright 2026 anabology. The engine is vendored unchanged with its
licence and the OFL texts of its fonts in
[`server/src/remotion/public/lyric-engine/`](../server/src/remotion/public/lyric-engine/);
`server/src/song/NOTICE.md` and `server/src/lyric-video/NOTICE.md` name the
ported modules. [Architecture](architecture.md#song-analysis) describes how the
two tools are built.
