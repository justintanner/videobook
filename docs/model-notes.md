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
**Kling o3 Standard** image-to-video; **Kandinsky 6.0 Pro** and **Lite** text-
and image-to-video and **Kandinsky 6.0 VSR**, which upscales about the first
five seconds of a clip; **H3 Max Relight** and the 16-bit Pixel, Hand Drawn,
Low Poly, Retro Toon 70s and VHS **H3 Max** styles; **PixVerse VibeMV** music
videos from a song; **Pixelcut Looping Video**; **Creatify Boreal**; **Mirelo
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
