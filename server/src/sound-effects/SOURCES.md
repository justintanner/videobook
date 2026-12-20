# Built-in Recorded Sound Effect Sources

Every recording in `recordings/` is normalized to 48 kHz stereo MP3 (128 kbps, peak around -6 dB to match `synth.ts`). `monkeys_spinning_monkeys.mp3` is 96 kbps: it ships in the server and in the web UI, and at 128 kbps the npm package is larger than the 8 MiB limit in `tools/pack-install-smoke.mjs`.

Four recordings are not public domain. `shutdown`, `vine_boom` and `oh_no` have no license that covers redistributing the file and are bundled at the operator's request. `tiptoes` is CC BY 4.0: a published video that uses it must credit the composer, and the file carries the credit in its tags because this table is not in the npm package.

| Sound ID | File | Source | Author | License |
|---|---|---|---|---|
| `shutdown` | `windows_shutdown.mp3` | Operator-supplied recording (see commit `4bbf7a4a`) | Microsoft | Proprietary (bundled per operator choice) |
| `boing` | `boing.mp3` | https://freesound.org/people/reelworldstudio/sounds/161122/ | `reelworldstudio` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `cartoon_laugh` | `cartoon_laugh.mp3` | https://freesound.org/people/NightDrawr/sounds/792953/ | `NightDrawr` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `fart` | `fart.mp3` | https://freesound.org/people/bassimat/sounds/840755/ | `bassimat` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `clown_horn` | `clown_horn.mp3` | https://freesound.org/people/Qvantor/sounds/882290/ | `Qvantor` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `slide_whistle` | `slide_whistle.mp3` | https://freesound.org/people/v0idation/sounds/497093/ | `v0idation` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `sparkle` | `sparkle.mp3` | https://freesound.org/people/Qvantor/sounds/882268/ | `Qvantor` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `bonk` | `bonk.mp3` | https://freesound.org/people/Qvantor/sounds/882289/ | `Qvantor` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `cinematic_whoosh` | `cinematic_whoosh.mp3` | https://freesound.org/people/AudioPapkin/sounds/648729/ | `AudioPapkin` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `boom` | `boom.mp3` | https://freesound.org/people/modusmogulus/sounds/802074/ | `modusmogulus` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `record_scratch` | `record_scratch.mp3` | https://freesound.org/people/ludvique/sounds/71853/ | `ludvique` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `sad_trombone` | `sad_trombone.mp3` | https://freesound.org/people/kirbydx/sounds/175409/ | `kirbydx` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `rimshot` | `rimshot.mp3` | https://freesound.org/people/Vein_Adams/sounds/713649/ | `Vein_Adams` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `wtf` | `wtf.mp3` | https://freesound.org/people/evilsqirrel/sounds/132424/ | `evilsqirrel` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `bruh` | `bruh.mp3` | https://freesound.org/people/Autellaem/sounds/534387/ | `Autellaem` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `gasp` | `gasp.mp3` | https://freesound.org/people/laft2k/sounds/437667/ | `laft2k` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `airhorn` | `airhorn.mp3` | https://freesound.org/people/neopolitansixth/sounds/547020/ | `neopolitansixth` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `bleep` | `bleep.mp3` | https://freesound.org/people/mattskydoodle/sounds/195116/ | `mattskydoodle` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `cartoon_footsteps` | `cartoon_footsteps.mp3` | https://freesound.org/people/citeyo1/sounds/430527/ | `citeyo1` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `slip` | `slip.mp3` | https://freesound.org/people/Qvantor/sounds/882287/ | `Qvantor` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `camera_shutter` | `camera_shutter.mp3` | https://freesound.org/people/tnk/sounds/538142/ | `tnk` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `cash_register` | `cash_register.mp3` | https://freesound.org/people/CapsLok/sounds/184438/ | `CapsLok` | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| `vine_boom` | `vine_boom.mp3` | https://www.bluezone-corporation.com/blog/original-vine-boom-sound-effect (`Bluezone-Cimpact-sound-001.wav`) | Bluezone Corporation | Bluezone's free license for this file: use in videos, apps and games is allowed; reselling it, including it in a sound library or plugin and offering it for direct download are not (bundled at the operator's request) |
| `oh_no` | `oh_no.mp3` | https://www.myinstants.com/en/instant/oh-no-no-no-tik-tok-song-sound-effect-63466/ (5.5 s extract) | Unverified: the hook of Kreepa's "Oh No", after The Shangri-Las' "Remember (Walking in the Sand)" | Copyrighted recording, no license (bundled at the operator's request) |
| `tiptoes` | `monkeys_spinning_monkeys.mp3` | https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400011 | Kevin MacLeod (incompetech.com) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): "Monkeys Spinning Monkeys" Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0 License |
