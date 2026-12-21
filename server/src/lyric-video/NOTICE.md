# Attribution Notice

The lyric video modules in this directory listed below are TypeScript ports of Claudia (`https://github.com/anabologyco-maker/claudia-bot`), version 0.3.7, pinned at commit `56dabc8534071cdddc701dca84246db2f094388b`. Claudia's renderer engine (`engine/`) is vendored unchanged, with its `LICENSE` and the fonts' OFL texts, in `server/src/remotion/public/lyric-engine/`; `VENDORED.json` there names the commit and a hash for every file, and `scripts/vendor-lyric-engine.mjs` refreshes it.

Specifically, the modules are ported from:
- `frames.ts`: `slop/render/frames.py` (frames drawn in chunks, written as `f%05d.jpg`) and `slop/render/browser.py` (the engine page's boot, `drawn(t)` and media checks)
- `probes.ts`: `slop/render/browser.py` (the lyric gate's token times and keys) and `slop/render/layers.py` (the layer rule at each shot's middle frame)
- `audit.ts`: `slop/board/audit.py` (the tile, cuts, words_typed, graphics and todo gates, and the lead share and banned word checks, which are warnings here)
- `export.ts`: `slop/edit/export.py` (`build_beats`, `build_hits`, the words-only fallback of `build_lyr`, and the `window.*` data scripts) and `slop/audio/engine_assets.py` (the hits conversion)
- `stage.ts`: `slop/edit/export.py` (`extract_frames` and `export_plates`: JPEG frames at `-q:v 2`, plates of at most 2400 px at quality 92); clips are cut per segment from their in point instead of whole, and scaled to cover the frame without enlarging instead of to the project width
- `encode.ts`: `slop/render/encode.py` (the master's filter, colour tags, x264 and AAC settings, the one frame of padded silence, and `verify`)
- `flash.ts`: `slop/render/flash.py` (`luminance_frames` and `count_flashes`, read here as a stream)
- `draft.ts`: `slop/board/draft.py` (`plan_cuts`, the pace tables, the type mode per line) and `section_kind` and `sections_with_kind` from `slop/board/common.py`; a post-chorus paces as `post` here, not as a chorus
- `test-demo-project.ts`: `tests/fixtures/engine/make_demo.py` (`write_audio`, the demo song)
- `test-analysis.ts`: `tests/fixtures/board/board_synth.py` (`beat_grid`) and `song3` from `tests/test_board_cmds.py`
- `fixtures/claudia-draft-cuts.json`: the cuts Claudia's `plan_cuts` makes on `song3` and the demo at the quick, studio and director paces
- `tests/fixtures/lyric-video/demo-project/`: a copy of `tests/fixtures/engine/demo-project/`

Claudia is licensed under the MIT License:

```text
MIT License

Copyright (c) 2026 anabology

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
