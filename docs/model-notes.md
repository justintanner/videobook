# Generation model notes

Notes on which models the picker offers and how their costs are estimated. The full catalog, generated from the code, is in [generation-models.md](generation-models.md).

New image editing sessions default to **Nano Banana 3 Edit** on Kie. Explicit
model choices, a book's last-used edit model and saved producer reruns keep
their chosen model, so an edit that already names Nano Banana 2.1 stays on it.
Nano Banana 3 has no output format setting: Kie returns it as a JPEG (a PNG only
with a transparent background), and the editor stores every result as
`original.png`, so a default edit passes through JPEG once where Nano Banana 2.1
was asked for a PNG.

Video generation also includes **Vidu Q4 image-to-video** and **Vidu Q4
reference-to-video** through KIE. Both support 3–16 seconds, 540p through 4k,
and optional generated audio. Image-to-video uses one image and inherits its
aspect ratio. Reference-to-video accepts 1–15 images and up to three MP3 audio
references, each 3–12 seconds and at most 50 MB. Cost previews use the selected
duration and resolution from Apicity's published rates.

Apicity 0.15.0 adds these fal models to the picker, shown under the names
`@apicity/cost` publishes: **Seedance 2 US** text, image and reference video;
**Kling o3 Standard** image-to-video; **Kandinsky 6.0 Pro** text- and
image-to-video; **H3 Max Relight**; **PixVerse VibeMV** music
videos from a song; **Pixelcut Looping Video**; **Mirelo
SFX 2.0** soundtracks for an existing video; **Flux 2 Flex**; **Bria Guided
Remove Background** and **Fibo Edit 1.5 Expand**; and **Marigold V2** depth,
normal and albedo maps. The fal routes for Nano Banana 2.1, Vidu Q4 and
Seedance 2.5 US stay out of the picker because KIE already serves those models
there; they, and Seedance 2.5 draft completion, remain available to
`generate_image`, `generate_video` and `list_generation_models` with
`include_hidden`. Since 0.16.0 fal Seedance estimates come from the output size,
resolution and duration. Dynamically billed fal models use fal's historical
average per call when `FAL_ADMIN_API_KEY` is set, and that estimate warns that
it ignores the request. Without that key they stay at $0 with a warning naming
the billed unit. See [docs/apicity-gaps.md](apicity-gaps.md).

**Kling 4.5 Preview** is in the picker through MachGen (text, and a first
frame, a last frame alone, or both), fal (text, a first frame, a last frame
alone or both, and 1 to 9 reference images) and Kie (text, a first frame with
an optional last frame, and 1 to 9 reference images named `@image_1` to
`@image_9`). It makes 3–45 second clips at 480p or 1080p and starts at 1080p;
480p is a cheaper draft (on Kie, $0.059/s at 480p and $0.221/s at 1080p, with
resolution and duration always sent so Kie does not fall back to a 30 second
1080p bill). Sound is always on. MachGen can also choose the length itself, and
then the cost is unknown until the clip is made. **MAGI-2** is also in the
picker through Kie for frames-to-video (`kie:magi-2/image-to-video`) and
references-to-video (`kie:magi-2/reference-to-video`, up to 10 images, 5 videos
and 5 audio clips, references not billed; both 4–30 seconds at 1080p for
$0.088/s) alongside fal and WaveSpeed. **Muse Image 2** is in the picker
through Kie (`kie:muse/image-2-0`, text, edits and combining up to 10 images
named `@Image1` to `@Image10` at 1K, 2K or explicit pixel sizes in WebP, PNG or
JPEG, $0.005 per image), MachGen (text and
edits of up to 10 images at fixed 1K and 2K sizes, $0.005 per image) and
WaveSpeed (text to image across 11 aspect ratios at 1K or 2K, JPEG, PNG or
WebP, $0.01 per image). **Lyria 4** is in the picker through WaveSpeed for
music generation (1–20,000 character prompt, optional instrumental reference
clip of at least 3 seconds, MP3 or WAV output, $0.125 per generation).

For audio generation, **Suno V6** (`kie:ai-music-api/generate`) offers
`V6_1` and `V6_1_WILD` alongside `V6`, `V6_MINI` and `V6_WILD` (default stays
`V6`, $0.06 per request or $0.12 with Max Mode). **Suno Speech**
(`kie:ai-music-api/speech`, under `speech`) speaks the user's text directly as
an explicit script (`customMode: true`, 1–5,000 characters) with optional
`model`, `tone`, `variety` (0–4), `vocalGender` (`f`/`m`) and
`backgroundMusic` controls at a flat $0.06 per request, returning two tracks
whose first audio track is kept like `kie:ai-music-api/generate`. **Seed Audio 1.5 Text to
Audio** (`kie:bytedance/seed-audio-1-5-text-to-audio`, under `dialogue`) makes
spoken scenes with sound effects and music at $0.00225/s: spoken words must be
inside quotes (shown in the picker and review before anything is sent), with
either up to 6 reference voice clips or 1 scene image, never both. **Mureka
V9.6** on fal (`fal:mureka/v9.6/generate/song` and
`fal:mureka/v9.6/generate/instrumental`) always defaults to `num_outputs: 1`
(songs cost $0.15 with lyrics and $0.50 from a prompt alone; instrumentals cost
$0.15). WaveSpeed sells the same two models at $0.225 each, whatever the length:
**Mureka V9.6 Song** (`wavespeed:mureka-ai/mureka-v9.6/generate-song`) sings the
text of the cell as lyrics and takes the style as an option, so it is a family
of its own, and **Mureka V9.6 Instrumental**
(`wavespeed:mureka-ai/mureka-v9.6/generate-bgm`) shares fal's family. Both, and
the three **Mureka V9.5** models on WaveSpeed ($0.225 per song from lyrics or
instrumental, $0.75 per song from a prompt), take an optional length of 120–300
seconds, which a song cannot combine with a reference, vocal or melody file id.
**ACE Music v1** on WaveSpeed (`wavespeed:ace-music/ace-music-v1`) is a
hosted 30–360 second vocal or instrumental (without lyrics) music generator at
$0.15 per song.

**Seedance 2.6** and **Seedance 2.6 Flash** are in the picker through Kie, fal,
WaveSpeed and Nunchux, and Seedance 2.6 also through MachGen. Both make 4–30
second clips with sound from text, a first and last frame, or references, and on
every provider except Nunchux they can edit or extend an existing video (on
MachGen, through the reference video operation of the References type). Seedance
2.6 runs at 720p, 1080p or 4k with up to 30 images, 10 videos and 10 audio
clips; Flash runs at 720p or 1080p with up to 10, 5 and 5. There is no 480p and
no draft. All of them start at 1080p. A 12 second 1080p clip from text is
estimated at 10.05 USD on Kie, 11.40 on WaveSpeed and 14.98 on fal, and Flash
at 2.71, 3.84 and 4.92. fal image-to-video, edit and extend have no published
price that fits the request, so their estimate is $0 with a warning. The default
video model is unchanged, and "Seedance" without a version in chat still means
2.5.

## One output per generation

A generation saves one output, and providers bill every output they return. So
`server/src/media/output-count.ts` refuses a request for more than one before
anything is sent, in the tool call, the estimate and the queued job:

- **Output counts** (`num_images`, `n`, `count`, `num_samples`, `num_outputs`,
  `number_of_songs`, `max_images`) accept 1 only. The error says how many times
  to run the generation instead.
- **Kling 4.0 Image series** (`mode: series` on Kie, `result_type: series` on
  fal) is refused, and fal's `series_amount` is not offered.
- **Layer models** (`kie:seedream/5-5-layer-decomposition`,
  `kie:seedream/5-flash-layer-decomposition`,
  `fal:bytedance/seedream/v5/flash/layerize`) are hidden and refused, because
  they bill every layer. `analyze_image_subjects` splits an image and keeps every
  layer.

`server/src/media/output-count.test.ts` reads the count fields from the provider
schemas, so a new model with a count above 1 fails it until the count is covered.
