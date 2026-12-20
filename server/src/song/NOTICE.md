# Attribution Notice

The song analysis modules in this directory listed below are TypeScript ports of Claudia (`https://github.com/anabologyco-maker/claudia-bot`), version 0.3.7, pinned at commit `56dabc8534071cdddc701dca84246db2f094388b`.

Specifically, the modules are ported from:
- `beat-map.ts`, `onset-envelope.ts`: `slop/audio/beatmap.py`
- `test-song.ts`: `tests/fixtures/audio/synth.py`
- `hits.ts`: `slop/audio/hits.py`
- `sections.ts`: `slop/audio/sections.py`
- `lyric-sheet.ts`: `slop/audio/sections.py` (tags and blocks), `slop/audio/align.py` (word splitting and the sheet lint), `slop/audio/pron.py` (numbers as words), `slop/util.py` (lyric lines)
- `display.ts`: `slop/audio/display.py`
- `ear-check.ts`: `slop/audio/report.py` (the ear-check list) and `slop/audio/merge.py` (word gaps)
- `fixtures/claudia-hits-claps.json`: the output of `slop/audio/hits.py` on the synthetic song with backbeat claps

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
