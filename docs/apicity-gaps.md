# @apicity bugs, gaps, and quirks that Videocity works around

This document tracks provider-package behavior that Videocity cannot consume
directly. It was re-audited against the installed `@apicity/*@0.8.8` packages on
2026-08-07 after Videocity finished adopting 0.8.8 (cost adapters, derived
schemas, removed obsolete shims). Where Apicity exposes a correct schema or
registry entry, Videocity derives the corresponding enum, range, default, string
length, slot count, model slug, or price instead of re-declaring it.

Videobook now uses Apicity 0.34.2 (2026-12-25). Image, video and audio
generation run through the media catalog in `server/src/media/catalog.ts`: each
entry names one provider endpoint, and its fields, enums, ranges, defaults and
prices come from the installed `@apicity/*` zod schemas and `@apicity/cost`.
Nano Banana 3 and Gemini Omni 1.2 Flash through KIE are the default image and
video models. GPT Image 2.5 Sunburst and Flare remain selectable; GPT Image 2 stays
hidden for historical records and already queued work.

Every `@apicity/*` package installs from npm. The OpenAI and xAI server
realtime transports, X post metrics lookup and Dropbox upload sessions that
Videobook vendored as patched 0.15.0 tarballs shipped in 0.16.1 (apicity
`ac-j3d6ki.10`–`.12`), so `vendor/` holds no Apicity archives or patches.

The new cost tables price Seedance 2.5 by reference-video presence, and count
input plus output video duration for Seedance, Wan 3.0, MiniMax H3 reference
video, and HappyHorse edits. Estimates resolve local reference durations; KIE
job submission persists the same duration hints outside the provider payload
(fal submissions do not yet; see §41).
Unknown reference durations produce an unavailable estimate instead of an
output-only quote.

Book usage uses Apicity's `extractActual` and `mergeActuals` for provider
responses, including terminal result headers. Provider-stated charges are
reported; prices derived from measured usage are estimated. Each billable call
also stores the strict `estimateEndpoint` quote beside that actual
(`estimateUsd`, its source, and the rate date). The quote remains when the
actual arrives. Rows record the notebook, cell, and job that made the call. A
call with no cell counts only toward the book total. A job that makes several
calls writes one row per call, and those rows share that job and cell. MachGen
completion reads `GET /api/v0/tasks/{id}/billing` once. That read is free. It
records the stated charge. A failed read leaves the quote in place and logs
one `machgen-billing-failed` diagnostic. Usage without a supported rate stays
unpriced with the upstream warning. The tables now price GPT-5.6 Sol, GPT-6
Astra and transcription seconds. Realtime WebSocket events use the same
extraction path but never reach HTTP HAR capture. Accounting starts at rollout
and does not reconstruct older usage.

Sections written before 2026-10-16 name per-model tools (`generate_kie_*`,
`generate_fal_*`), `payload-builders.ts`, `cost-adapters.ts` and similar
modules. Commit d8814110 replaced them with the media catalog in
`server/src/media/`, so those references are history. Each OPEN or PARTIAL
section and the status table name the code that carries a workaround today.

Legend: **bug** = the published contract is wrong or internally inconsistent;
**gap** = the published contract omits required information; **quirk** = correct
provider behavior that cannot be represented directly in Videocity's field-level
UI schema.

## 1. (quirk) ~~Mixed Zod major versions~~ — RESOLVED in 0.6.1

All installed provider packages use Zod 4. Videocity's readers in
`server/src/zod-slots.ts` therefore inspect only the Zod 4 layout.

## 2. (quirk) Grok image-to-video `spicy` mode is conditional — RESOLVED UPSTREAM

`@apicity/kie` constrains the image-to-video prompt to 4096 characters, removes
`auto` from its aspect ratios, bounds duration to integer seconds from 6 through
30, rejects `spicy` when external `image_urls` are supplied, and requires exactly
one of `image_urls` or `task_id`. `spicy` remains valid for the separate
`task_id` reuse path.

Videocity's `generate_grok_imagine_video` tool only exposes the external-image
path, while its generated form schema is field-level and cannot express that
cross-field condition. It therefore derives the provider's base mode enum and
filters out `spicy`; the payload builder also normalizes stale saved `spicy`
values to `normal`, omits `index` on the `image_urls` path (Kie treats `index` as
`task_id`-only), and rewrites prompt `@img-*` mentions to `@imageN` after
ordering `image_urls` by first prompt mention.

Update 2026-10-17: that tool and its payload builder are gone. The
`kie:grok-imagine/image-to-video` catalog entry advertises the schema's full
`fun`/`normal`/`spicy` enum plus `task_id` and `index`, and the apicity
refinement rejects `spicy` with external `image_urls` while the request is
built (`spicy mode is unavailable with external image_urls`), before any
submission. Stored requests are no longer rewritten from `spicy` to `normal`.

## 3. (gap) ~~Fal model aliases use output types~~ — RESOLVED in 0.8.8 (adopted)

Kie, Alibaba, xAI, and the other request-oriented packages now export request
aliases as `z.input<typeof Schema>`, matching `*RequestInput` aliases, and
separate parsed output aliases. Videocity removed the broad assembled-object
assertions that had compensated for output-typed defaults in
`server/src/payload-builders.ts`. Narrow casts remain only at app boundaries
where Videocity intentionally accepts a different local wire shape and converts
it to a provider enum or number.

`@apicity/fal@0.8.8` also switched its request aliases to `z.input` and exports
`FalEndpointInputMap` / `FalQueueSubmitRequest<Id>` for endpoint-specific queue
input. Videocity adopted the typed map: `submitFalJob`
(`server/src/jobs/_fal-shared.ts`) is generic over the endpoint id and every
fal job assembles its input as `FalEndpointInputMap["<endpoint>"]`, so unknown
or missing fields now fail at compile time — the defect class that let the
Seedream `auto_4K` junk boolean ship (§23).

One residual upstream nit: `FAL_ENDPOINT_REQUEST_SCHEMAS` keys Qwen edit as
`fal-ai/qwen-image-edit`, but the real fal endpoint (and Videocity's wire id)
is `fal-ai/qwen-image/edit`. That one job therefore stays on the untyped
fallback branch until the upstream key is fixed.

Update 2026-10-17: that note was wrong. Fal's live queue OpenAPI serves
`fal-ai/qwen-image-edit` and returns 404 for `fal-ai/qwen-image/edit`, so the
apicity key is the real endpoint, and the hidden `fal:fal-ai/qwen-image-edit`
catalog entry submits to it.

## 4. (gap) ~~Alibaba Qwen stable model and slot schemas~~ — RESOLVED in 0.7.3

`@apicity/alibaba` exports:

- `AlibabaQwenImageGenerationImageSlotsSchema` and
  `AlibabaQwenImageEditImageSlotsSchema`;
- `AlibabaQwenImageGenerationStableModelSchema` and
  `AlibabaQwenImageEditStableModelSchema`;
- the shared multimodal parameter schemas.

The Qwen generation/edit tools and image-model registry now derive their model
lists, reference cardinality, parameter ranges, defaults, and string limits from
those exports. No curated stable-model mirror remains.

## 5. (gap) ~~No standalone Alibaba video model enum~~ — RESOLVED

`AlibabaVideoSynthesisModelSchema` exports the exact
`wan2.7-i2v`/`wan2.7-videoedit` domain. The tool, UI registry, job payload, and
payload builder now use that schema/type directly.

Update 2026-08-25 (vb-2erh.2): the alibaba-native Wan 2.7 video tool was
retired with all Wan 2.x surfaces; see §37 for the Wan 3.0 routing decision.

## 6. (gap) ~~No exported HappyHorse duration schema~~ — RESOLVED

`@apicity/kie` exports `HappyHorseDurationSchema` for integer durations from 3
through 15 seconds. All three HappyHorse 1.1 generation tools and their generated
form schemas now derive from it.

## 7. (gap) ~~`@apicity/x` had no `users/me` endpoint~~ — RESOLVED in 0.7.0

Videocity uses `x.get.v2.users.me()` through
`server/src/x/authenticated-handle.ts`, retaining its local handle cache only as
an offline fallback.

## 8. (quirk) Deliberate Videocity restrictions that differ from a base schema

| Catalog entry                                          | Videobook                                  | Base Apicity schema                             | Reason                                                              |
| ------------------------------------------------------ | ------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------- |
| `kie:bytedance/seedance-2-5` with a frame              | `aspect_ratio` set to `adaptive`           | rejects fixed ratios for frame tasks            | keeps frame requests valid instead of failing; see §40              |
| `fal:bytedance/seedance-2.0/us/reference-to-video`     | requires an image or video reference       | references optional; audio needs a visual       | without a visual reference the request is text-to-video             |
| `fal:bytedance/seedance-2.5/us/reference-to-video`     | v2v and extend modes require a video       | `task` editing/extension with optional videos   | editing and extension continue a reference video; see §42           |

The catalog expresses these with `frameOptions` and mode `requireAny` in
`server/src/media/catalog.ts`; every other field, enum and range comes straight
from the apicity schemas. Before the catalog (d8814110) this table listed the
Grok `spicy` and `index` filters of the removed `generate_grok_imagine_video`
tool (§2). The Bria guided background removal row ended in 0.16.0, when the
schema itself started requiring `image_url` (§42).

## 9. (gap) ~~HappyHorse 1.1 slugs and pricing~~ — RESOLVED in 0.6.1

`@apicity/cost` prices the three `happyhorse-1-1/*` generation endpoints.
Videocity uses their actual model slugs and no longer admits them through a
missing-cost paygate exception.

## 10. (gap) ~~Seedance 2 Mini slug and pricing~~ — RESOLVED in 0.6.1

`@apicity/cost` registers `bytedance/seedance-2-mini` and its 480p/720p
per-second rates. Videocity uses `modelSlug`, a normal cost adapter, and bounded
paygate pricing.

## 11. (bug) ~~Kie media fields require public URLs before upload~~ — RESOLVED in 0.8.8 (verified retired)

`@apicity/kie` accepts plain strings for Seedance 2 Mini reference media and
Qwen2 image-edit media at the construction boundary, so bare `@img-*` / `@vid-*`
slugs validate. The videobook shims are gone: the Seedance 2 shared tool derives
reference fields from the schema (no pre-check omission) and
`slugAsPlaceholderUrl` no longer exists anywhere in `server/src`. Jobs still
upload local assets to public CDN URLs before calling Kie — that step is a
provider requirement, not a workaround.

## 12. (gap) ~~Gemini Omni slug and pricing~~ — RESOLVED in 0.7.3

`@apicity/cost` registers `gemini-omni-video`, the `geminiomni` model slug, and
T2V/V2V rate rows. Videocity uses `modelSlug` for asset/job names and a normal
cost adapter. String-duration and V2V selector defects from 0.7.3 were fixed in
0.8.0 (see §21); both T2V and V2V mint bounded OTPs without paygate exceptions.

## 13. (gap) ~~No Gemini Omni character-create endpoint~~ — RESOLVED UPSTREAM

`@apicity/kie` exports both `kie.post.api.v1.omni.audio.create` and
`kie.post.api.v1.omni.character.create`, including request/response schemas.
Videocity does not yet expose Kie audio/character ID-minting workflows, so its
Gemini Omni generation tool intentionally omits optional `audio_ids` and
`character_ids`. That is a Videocity product gap, not an Apicity gap.

## 19. (bug) ~~ElevenLabs Sound Generation omits the 450-character cap~~ — RESOLVED in 0.8.0

`ElevenLabsSoundGenerationRequestSchema.shape.text` now has `.max(450)`.
Videocity sets `MAX_SOUND_GENERATION_PROMPT_CHARS` from
`shape.text.maxLength` (no hard-coded 450).

## 20. (bug) ~~xAI Responses search contract is stale~~ — RESOLVED in 0.8.0

`search_parameters` is retired with an explicit error pointing at Agent Tools
`tools: [{ type: "web_search" }]`. Videocity already uses that path in
`verify_x_mentions`.

## 21. (bug) ~~Gemini Omni cost selectors cannot price the published request shape correctly~~ — RESOLVED in 0.8.0

`@apicity/cost@0.8.0` coerces string durations and publishes V2V keys as
`v2v|N` (no trailing empty resolution). Videocity removed the duration
normalization and V2V paygate exception; T2V and V2V both mint bounded OTPs.

## 22. (gap) ~~xAI reference-video duration cap absent~~ — RESOLVED in 0.8.8 (adopted)

`@apicity/xai` carries the cross-field refine "duration must be at most 10
seconds when using reference images" on `XaiVideoGenerateRequestSchema` (plus
the `.max(7)` on `reference_images` / `reference_image_file_ids`).
`generate_grok_imagine_ref_video` validates the assembled request through that
schema and surfaces the schema message, so the rule and any future changes
derive from the package; the hand-rolled `Number(duration) > 10` check and its
hard-coded error string are gone.

## 23. (bug) ~~Fal Seedream 5 Lite input schema incomplete~~ — RESOLVED in 0.8.8 (adopted)

`@apicity/fal` documents `auto_4K` as an `image_size` **preset** in
`FalSeedreamV5LiteImageSizeSchema` (not a standalone boolean), carries no
`auto_4K` field on the request schemas, and bounds `num_images` / `max_images`
to integers in [1, 6]. Videocity's Seedream fal tools dropped the hand-declared
`auto_4K: z.boolean()` — a junk field the untyped queue submission let through
(§3), so a 4K request silently got the default size — and derive `image_size`
(with the `auto_4K` preset) and the count bounds via `apicityField`.
`return_byteplus_urls` is documented on the text-to-image surface only and is
deliberately not exposed: Videocity ingests through its own CDN download path.

Update 2026-10-17: the catalog derives every option from the schema, so
`return_byteplus_urls` is now an ordinary option on the hidden
`fal:fal-ai/bytedance/seedream/v5/lite/text-to-image` entry. Completion
downloads whatever output URL fal returns.

## 24. (bug) ~~Fal Nano Banana edit reference caps missing~~ — RESOLVED in 0.8.8 (decided: no cap)

Upstream investigated and concluded Fal documents no `image_urls` cap for the
Nano Banana 2 / Pro edit endpoints, so `@apicity/fal` deliberately leaves the
arrays unbounded. Videocity removed its local `.min(1).max(14)` append on
`image_refs` (kept `.min(1)`) and defers to the provider contract — a
provider-side rejection would surface naturally. The original Fal-docs
rationale for the local cap is gone, so this stops being an upstream ask.

## 25. (gap) ~~Kie OmniHuman and Volcengine models are absent from the cost registry~~ — RESOLVED in 0.8.0

`@apicity/cost@0.8.0` registers slugs (`oh1p5`, `vlipsync`) and per-second rates
for both models. Schemas still omit duration (output follows driving audio /
source video), so callers pass the typed `costHints.durationSeconds` side
channel — see §30.

Tools use `modelSlug("kie", …)` for asset/job names; cost adapters + job
handlers pass `KieCostHints` from source audio/video metadata.
`COST_TABLE_PENDING_MODELS` was removed; OTP minting fails closed without a
duration hint.

## 26. (gap) ~~Fal cost coverage is image-only~~ — RESOLVED in 0.8.8 (adopted)

`@apicity/cost` prices every fal family Videocity ships: Kling Video v3
pro/standard t2v+i2v (audio-tiered per second), Seedance 2.0 and Fast
t2v/i2v/r2v (token-metered per second), Wan v2.7 t2v/i2v (resolution-tiered)
and r2v/edit-video (flat per second), Wan/Qwen/Seedream/Nano-Banana/Grok image
and edit endpoints, and Grok Imagine video i2v/r2v/extend. `FAL_ADAPTERS` in
`server/src/cost-adapters.ts` now covers all of them. The "—" path remains only
for `google/nano-banana-2-lite`(/`-lite/edit`), which upstream declares
dynamic-pricing, and `xai/grok-imagine-video/edit-video`, which has no
published rate.

Update 2026-08-25 (vb-2erh): all Wan 2.7 fal tools/adapters were retired
(vb-2erh.2). Wan 3.0 Prime t2v/i2v/r2v is priced via `falVideo`
($0.05/output second); the base `alibaba/wan-3.0/*` tier and
`alibaba/qwen-image-3/edit` are upstream dynamic-pricing (per compute second),
so they keep the unpriced "—" path with no adapter.

Update 2026-10-17 (0.15.0): `@apicity/cost` replaced the per-second fal
Seedance 2.0 and 2.5 tables with output-token metering that a request cannot
determine, so every fal Seedance endpoint, US twins included, now estimates $0
with a warning. Fal endpoints first catalogued from 0.15.0 are covered in §41.

## 27. (gap) ~~xAI media generation has no per-unit cost contract~~ — RESOLVED in 0.8.0

Per-second video (`grok-imagine-video*`) and per-generation image
(`grok-imagine-image*`) rates are registered. Video units read top-level
`duration` only. Videocity's `getCostAdapter` routes `_provider: "xai"` to
`XAI_ADAPTERS` (docs.x.ai model keys), not Kie `grok-imagine/*` slugs.

## 28. (gap) ~~Alibaba media cost is incomplete for non-pro image~~ — RESOLVED in 0.8.8 (adopted)

`@apicity/cost` registers `wan2.7-image` (slug `wan2p7`) at the
International-region list rate of $0.03/image; the pro rate stays $0.075.
`ALIBABA_ADAPTERS` covers `generate_alibaba_wan_2_7_text_to_image` via the
normal `alibabaImage("wan2.7-image")` adapter; the unpriced "—" display path
for that tool is gone.

Update 2026-08-25 (vb-2erh.2): `generate_alibaba_wan_2_7_text_to_image` was
retired with all Wan 2.x surfaces, so `ALIBABA_ADAPTERS` no longer carries a
Wan entry; see §37.

## 29. (gap) ~~ElevenLabs TTS text limits are model-specific but absent from the schema~~ — RESOLVED in 0.8.0

0.8.0 exports `ELEVENLABS_TEXT_TO_SPEECH_MODEL_TEXT_LIMITS` and enforces
per-model caps (with a default-model path when `model_id` is omitted) plus a
static 40k ceiling. Videocity leaves max validation to the package.

## 30. (gap) ~~Per-second cost extractors need out-of-band duration~~ — RESOLVED in 0.8.8 (adopted)

`@apicity/cost` prices several Kie models per second while their request schemas
have no duration field (output follows source/driving media):

| Model                                | Duration source |
| ------------------------------------ | --------------- |
| `happyhorse/video-edit`              | source video    |
| `kling-3.0/motion-control`           | motion video    |
| `omnihuman-1-5`                      | driving audio   |
| `omnihuman-2-0`                      | driving audio   |
| `volcengine/video-to-video-lip-sync` | driving audio   |

Videocity maps its measured `KieCostHints.duration` to the formal
`EstimateRequest.costHints.durationSeconds` side channel
(`toUpstreamCostHints` in `server/src/cost-adapters.ts`); the estimate-only
top-level `duration` payload injection (`normalizeKieCostPayload`) is deleted.
Everything else is unchanged: job handlers measure source media, hints persist
in `.generation-cost-hints.json` for queued re-submit, the OTP hashes the
verbatim wire request, `estimate_cost` enriches from asset `original` duration
metadata, and minting fails closed when no duration is readable.

Since the generic media catalog, each of these entries names the media its
output length follows with `outputLength` in `server/src/media/catalog.ts`.
`estimate_cost` and queued `generate_media` jobs both pass that media's length
as `costHints.durationSeconds` (vb-khz1, vb-77ty), so the KIE paygate estimate
is bounded and the usage row is priced. HappyHorse video edit also passes the
source as `inputDurationSeconds`: its page bills "Unit Price × (Input Video
Duration + Output Video Duration)" and returns a video as long as its 3-60 s
input. Kling 3.0 motion control output "will normally match the length of the
uploaded reference video" (3-30 s, at most 10 s with `character_orientation:
image`); a shorter output from complex motion is not refunded. Volcengine lip
sync follows its audio, not its source video: KIE's docs state the "output
duration follows the audio duration", trimming a longer source video and
looping a shorter one (read 2026-10-25).

## 31. (bug) ~~Fal area pricing guesses omitted image sizes~~ — RESOLVED in 0.8.6

`@apicity/cost` uses the documented `landscape_4_3` default for Flux dev, Flux
schnell, and Qwen Image. Qwen Image Edit publishes no fixed default, so omission
produces an unbounded warning; Hunyuan instruct edit continues to warn for its
upstream `auto` default. Explicit presets are still rounded up per image. No
Videocity change was needed.

## 32. (bug) ~~Kling 3.0 multi-shot requests can select the wrong sound rate~~ — RESOLVED in 0.8.6

`@apicity/cost` selects the sound tier for `multi_shots: true` plus omitted
`sound`, matching KIE's sound-enabled behavior; explicit `sound: false`
continues to use the base tier. No Videocity change was needed.

## 33. (gap) ~~ElevenLabs MCP metadata hides the default-model text cap~~ — RESOLVED in 0.8.6 (n/a for Videocity)

The provider schema enforces 10,000 characters when `model_id` is omitted and a
model-specific cap up to 40,000 when explicit, and the conditional rule is now
in the root request-schema description. The remaining MCP-surface half concerns
`@apicity/mcp-server`, which Videocity does not install — Videocity's own TTS
tool leaves max validation to the package (§29), so nothing here applies.

## 34. (gap) ~~KIE Nano Banana has a slug but no price~~ — RESOLVED in 0.8.6

`@apicity/cost` records KIE's published 4-credit rate as $0.02/image and removed
the model from the unpriced allowlist. No Videocity change was needed.

## 35. (gap) ~~KIE MiniMax H3 ships without cost slugs or pricing~~ — RESOLVED in 0.8.8 (adopted)

`@apicity/cost@0.8.8` registers all three `minimax-h3/*` endpoints under the
`mmh3` slug and prices them per second by resolution tier — 768P $0.1125/s, 2K
$0.1825/s (22.5 / 36.5 credits/s, verified kie.ai/pricing 2026-08-06), with 2K
as the documented upstream default. Videocity adopted the package contract end
to end:

- the local ceiling table (`server/src/minimax-h3-cost.ts`) and its two call
  sites (`mintKieOtp`, `estimateOne`) are deleted — the stands-down assertion
  fired as designed;
- the three generate tools use `modelSlug("kie", "minimax-h3/*")` like every
  other kie tool (new display labels are prefixed `mmh3-`; artifact identity is
  the grid address, so existing artifacts are unaffected);
- `VIDEO_COST_ADAPTERS` prices all three tools via `kieResolutionVideo` with a
  stated 6s default duration (the schema requires duration and has no default).

Related 0.8.8 pricing change with a paygate consequence: `grok-imagine/upscale`
is now floor-priced at its lowest published tier ($0.05) with a permanent
warning naming the two higher tiers no request field can select. `mintKieOtp`
therefore fails closed only when the estimate is zero (unknown model or
underivable units); a positive estimate with warnings is a floor the package
stands behind and is admitted.

## 36. (gap) ~~KIE MiniMax H3 reference clip duration bounds absent from schema~~ — RESOLVED UPSTREAM in 0.16.0

`MiniMaxH3ReferenceToVideoInputSchema` bounds only reference counts (max 9
images / 3 videos / 3 audios). Kie additionally enforces a per-clip duration
window at runtime: a live reference-to-video submit with a ~29.9s clip failed
with

```
content[2].video_url: invalid param: video duration 29917 ms,
expected [2000, 15000] ms (2013) (400)
```

Because the guard cannot see it, such a payload validates, mints a paygate
OTP, and burns a task attempt before Kie rejects it. Whether an equivalent
bound applies to reference audio is unverified — no audio rejection has been
observed.

**Former workaround (removed in d8814110, now a catalog rule):** `generate_kie_minimax_h3_reference_to_video` checked each plain
video ref's local `original` duration metadata before creating the output
artifact and fails fast outside 2–15s. Unknown durations pass through (Kie
stays the authority); slashed refs (`@asset/file.mp4`) are skipped because
artifact metadata does not describe sibling files.

**Ask Apicity:** document the reference clip duration window on the
reference-to-video schema (description at minimum), and confirm whether the
same bound applies to `reference_audio_urls`.

Update 2026-10-17 (0.15.0): the schema still bounds only reference counts. The
local check described above lived in the per-model tool, which d8814110
removed, so `kie:minimax-h3/reference-to-video` currently has no pre-submit
duration guard and an over-long clip fails at Kie after the paygate OTP.
Restoring it as catalog data is tracked in vb-6rct.

Update 2026-10-17 (0.16.1): `@apicity/kie` exports
`MiniMaxH3ReferenceClipDurationMs` (`ac-j3d6ki.2`): 2,000–15,000 ms per file and
15,000 ms combined, for reference videos and, per Kie's docs, reference audio
too. The schema descriptions state the same window. A URL carries no duration,
so the schema cannot enforce it. The `kie:minimax-h3/reference-to-video`
catalog entry now carries the constant as its `rules.refDurationMs`, and
`checkRefDurations` (`server/src/media/refs.ts`) applies it to every video and
audio ref with a known `original` duration, in `generate_video` before the
artifact exists and in the job before any upload or submission (vb-6rct).
Unknown durations and URLs still pass through to Kie.

---

## 37. (decision) Native DashScope Wan 3.0 intentionally not carried — DECIDED 2026-08-25 (wontfix)

With the Wan 2.x retirement (vb-2erh.2) the last alibaba-native
(DashScope) video tool was removed. `@apicity/alibaba` 0.11.0 reaches Wan
3.0 only through the versioned-id alias escape hatch (`wan3.0-i2v`,
`wan3.0-videoedit`), which skips the listed-model refinements for ratio /
audio_setting, and there is no native Prime tier. Since fal and kie both
cover Wan 3.0 and Wan 3.0 Prime end-to-end with first-class schemas and
cost entries, native DashScope video is deliberately dropped in favor of
those routes. Revisit only if Apicity ships listed Wan 3.0 enums with
native pricing.

---

## 38. (gap) KIE Qwen 2.1 cost slugs and pricing — RESOLVED in 0.13.2

`@apicity/cost` 0.13.2 registers `qwen2-1/text-to-image` and
`qwen2-1/image-to-image`, including their slugs and resolution rates.
Videobook derives the default resolution from the provider schemas and uses
these rates in previews and recorded usage. The i2i schema still accepts
1–10 reference images and an optional `mask_url` field that the picker does
not expose, matching the other Qwen tools.

---

## 39. (gap) ~~xAI realtime fields the vendored types do not model~~ — RESOLVED in 0.16.1 (adopted)

`XaiRealtimeSession` and the vendored realtime event types (`@apicity/xai`
0.15.0, commit recorded in `vendor/XAI_REVISION.txt`) do not model two xAI
speech-to-speech features Videobook uses. `conversation.item.create` with
`item.type = "force_message"` (an assistant item forced into the transcript
without a response.create round-trip) drives the voice activation line; the
item and content shapes ride `Record<string, unknown>` fields, so no vendor
patch is needed, but the events are untyped. `audio.output.speed` (0.7-1.5,
default 1.0) is likewise absent from `XaiRealtimeAudioConfig`, so the xAI
session leaves the pace at the provider default while the OpenAI session
pins speed 1 explicitly. Add the fields upstream rather than patching the
vendored tarball; until then the activation path stays dynamically shaped
and xAI pace is not configurable.

Update 2026-10-17 (0.16.1): the published xAI realtime transport
(`ac-j3d6ki.11`) types both. `xaiVoiceActivationEvent` returns a typed
`XaiRealtimeConversationItemCreate` carrying an `XaiRealtimeForceMessageItem`,
and the xAI session pins `audio.output.speed` to 1 like the OpenAI session.

---



## 40. (gap) ~~Seedance 2.5 frame aspect restriction~~ — RESOLVED in 0.14.0

KIE rejects first-frame and first/last-frame requests with a fixed aspect ratio:
`Seedance 2.5 first-frame and first-last-frame tasks only support adaptive aspect ratio`.
Since 0.14.0 `Seedance25RequestSchema` enforces the same rule with that message,
and its `aspect_ratio` description says frames require `adaptive`. Videobook
keeps setting frame requests to `adaptive` (the `kie:bytedance/seedance-2-5`
catalog entry's `frameOptions`, applied by the shared request builder for
generation, previews, notebook runs and retries), so a frame request succeeds
instead of failing validation. Frame controls explain that output follows the
first image and prevent fixed-ratio selection. Text and reference modes retain
their supported fixed ratios.

---

## 41. (gap) Fal 0.15.0 endpoints without a local rate — UPSTREAM BY DESIGN in 0.16.0

Videobook catalogues 32 fal image and video endpoints first published in
0.15.0. `@apicity/cost` 0.15.0 has no local rate for 17 of them: fal bills
them by compute seconds, output tokens or delivered output metadata, which a
request cannot determine. `computeEstimate` returns $0 with a warning that
points to fal's pricing-estimate API, so estimates, previews and book usage
show them as unpriced:

- `google/nano-banana-2.1` and `google/nano-banana-2.1/edit`
- `fal-ai/flux-2-flex`
- `bytedance/seedance-2.0/us/*` and `bytedance/seedance-2.5/us/*` text, image
  and reference video, plus `bytedance/seedance-2.5/draft/complete`
- `fal-ai/kandinsky6-pro/*` text and image video (`fal-ai/kandinsky6-lite/*`,
  `fal-ai/kandinsky6-vsr` and `fal-ai/kandinsky6-vsr/lite` were removed
  2026-12-20 in `vb-32cgn` after fal withdrew the endpoints)
- `mirelo-ai/sfx2.0/video-to-video`

The other 15 are priced: Bria guided background removal ($0.03 per image),
Bria Fibo Edit 1.5 Expand ($0.04 per image), Marigold V2 ($0.03 per image), the
five H3 Max styles (removed 2026-12-20 in `vb-32cgn` after fal withdrew the
style routes) and H3 Max Relight ($0.08 per second), Kling O3 Standard
image-to-video, Vidu Q4, PixVerse VibeMV, Pixelcut Looping Video and Creatify
Boreal (removed 2026-12-20 in `vb-ib35w` after fal withdrew the endpoint).
Relight and VibeMV take their seconds from the source video or song,
which their requests do not carry (the §30 out-of-band duration contract).
Estimates resolve those durations from local metadata, but fal submissions do
not yet persist duration hints, so their usage rows stay unpriced, as for the
existing H3 Max Recast, Insert Video and Turbo Extend entries (vb-t2pr).

Update 2026-10-17 (0.16.1): `@apicity/cost` prices fal Seedance from ByteDance's
output sizes (`ac-j3d6ki.3`, 1080p corrected in `ac-i5zo6h`): width × height ×
frames / 1024 tokens at each card's rate, with frames = 24 × duration + 1. The
2.0 and 2.5 US text-to-video, 2.0 US image-to-video and 2.5 US
reference-to-video entries now estimate from resolution, aspect ratio and
duration. Three Seedance requests remain unpriced, each with a specific
warning: 2.0 US reference-to-video without `video_urls`, 2.5 US image-to-video
(the output follows the image), and the draft completion (it keeps the draft's
aspect ratio). The other ten stay dynamic, and `FAL_DYNAMIC_BILLED_UNITS`
(`ac-j3d6ki.4`) names each one's billed unit in the warning: Nano Banana 2.1
and its edit (token-summed $1 units), FLUX.2 Flex (processed megapixels), the
four Kandinsky 6 text and image models (compute units; the two Lite models were
removed 2026-12-20 in `vb-32cgn`), both Kandinsky 6 VSR
models (output megapixels × frames; removed 2026-12-20 in `vb-32cgn`) and Mirelo SFX 2.0 (output seconds ×
samples). None is a constant a request determines, so a local table cannot price them.

Update 2026-10-21 (vb-x1xh): when `FAL_ADMIN_API_KEY` is set, estimates,
previews and usage rows for dynamically billed fal endpoints call
`resolveFalDynamicEstimate` with `callQuantity: 1`. That is fal's historical
average per call, and the estimate warns that the average ignores this request.
Queue results still omit `x-fal-billable-units`, so a finished run keeps that
same average rather than an exact unit price. Without the admin key, or when
the pricing call fails, the row stays at the local $0 with its warning.
Statically priced endpoints never call fal. Two Seedance requests stay on the
local formula and remain $0 until the request supplies the missing field:
2.0 US reference-to-video without `video_urls`, and 2.5 draft completion
without the draft's aspect ratio and duration. Those two are not historical
averages.

Update 2026-11-09 (vb-6bk9y, refreshed for vb-vlrsh): `@apicity/cost` 0.27.2
(apicity `ac-vo9l4a`, PR 656) gives `minimax/h3-max/extend-video` a local
per-second floor. The quote is the requested seconds times the card rate:
$0.05, $0.08, $0.16 or $0.32 per second at 480P, 768P, 1080P or 2K. A 2K
extend of 5 s quotes $1.60 and one of 15 s quotes $4.80, which is what fal
billed for those two requests. The card also bills reference tokens beyond the
included 4,096, which the payload's URLs do not determine. So the quote is a
lower bound, and its warning says so. Insert-video, reference-to-video and
turbo reference-to-video get the same floor from the payload's duration and
resolution. 3d-to-video and lip-sync get it from a duration hint.
`resolveFalDynamicEstimate` returns the floor without calling fal's pricing
API, with or without `FAL_ADMIN_API_KEY`. That holds even though Videobook
still passes `callQuantity: 1` for dynamic endpoints with no floor.

Usage rows store the floor on `estimateUsd` with `estimateSource`
`lower-bound` and keep it after `x-fal-billable-units` replaces `costUsd`. The
generation editor, command and run plans, job tiles, chain review and cell
cost rows show it as "at least" the figure, with the warning's reason. A
dynamic endpoint with no floor still quotes fal's historical average per call
(`estimateSource` `fal-historical-average`), labelled as a per-call average and
not this request's price.

For a dynamic endpoint, a result that states `x-fal-billable-units: 0` now
takes its 0 USD from the library's `unitQuantity: 0` answer. A statically
priced endpoint still records 0 USD locally, because the library ignores
`unitQuantity` there.

Update 2026-11-09 (vb-mx0nj): a completed fal queue result that omits
`x-fal-billable-units` no longer closes a dynamic call as a finished estimate.
The usage row keeps its quote on `estimateUsd` and records that it is awaiting
fal's billed units. A later result that carries the header still
replaces `costUsd`. A status poll that omits the header is unchanged.

---

## 42. (quirk) Fal 0.15.0 request shapes Videobook adapts — CONSUMER REQUIREMENT

- ~~`bria/guided-remove-background` defaults `image_url` to Bria's sample
  photo~~. Since 0.16.0 the schema requires `image_url` (`ac-j3d6ki.1`), so the
  catalog entry's image-only mode is gone and a run without a source image fails
  as an ordinary missing image ref.
- `mirelo-ai/sfx2.0/video-to-video` defaults `num_samples` to 2. Videobook keeps
  only the first output, so the catalog sends 1. Its prompt field is
  `text_prompt`.
- `pixverse/music-video/vibemv` has two optional image fields. The first image
  reference fills `image_url` (character); the second fills `style_image_url`,
  which fal only uses with the Custom style.
- Seedance 2.0/2.5 US and Kling O3 Standard image-to-video name the start frame
  `image_url`. Videobook maps it to the first-frame role so frame connections
  work as they do for KIE Seedance.
- `bytedance/seedance-2.5/us/reference-to-video` selects reference, editing or
  extension with `task`. Videobook exposes these as the r2v, v2v and extend
  modes; the mode sets `task`.
- Fal Vidu Q4 reference-to-video names inputs `[@reference_image_N]` and
  `[reference_audio_N]` (no `@` for audio). The `vidu` prompt dialect writes
  exactly that form.
- ~~`@apicity/cost` `MODEL_DISPLAY` has no titles for most new fal endpoints~~.
  Since 0.16.0 every fal endpoint has a display name and the five H3 Max styles
  have their own (`ac-j3d6ki.6`), so those catalog entries take the package
  name (the five H3 Max style rows were later removed 2026-12-20 in `vb-32cgn`
  after fal withdrew those routes). Local titles remain only to add a provider suffix such as "(Kie)" or to
  tell the Seedance 2.5 draft completion apart from Seedance 2.5.

---

## 43. (decision) Fal twins and draft completion hidden from the picker — DECIDED 2026-10-17

The fal routes for Nano Banana 2.1, Vidu Q4 and Seedance 2.5 US duplicate
models the picker already serves through KIE, so they are `hidden` catalog
entries, like the older fal Nano Banana and Wan 3.0 routes. They remain
available through `generate_image`, `generate_video` and
`list_generation_models` with `include_hidden`. `bytedance/seedance-2.5/draft/complete`
is hidden as well: it needs a `draft_id` from a fal Seedance 2.5 draft request,
and no catalogued model creates drafts, so callers must pass `draft_id` in
`options`.

KIE 0.15.0 adds no image or video model. Its Gemini 2.5 Flash and Gemini 3
Flash chat endpoints were replaced by Gemini 4 Argon (unused by Videobook), and
`qwen/text-to-image` lost its `image_size` default; Videobook catalogues only
the versioned Qwen models, so neither change reaches the catalog.

---

## 44. (quirk) MachGen 0.17.0 request shapes Videobook adapts — CONSUMER REQUIREMENT

`@apicity/machgen` publishes one generic `MachGenGenerateRequestSchema` for every
model and task type, so `server/src/media/machgen.ts` keeps a per-model table
taken from MachGen's model capability contract as captured on 2026-10-22: task
types, heights, durations, aspect ratios, audio, seed, and end-frame support.
Each catalog entry exposes flat fields (`first_frame_url`, `last_frame_url`,
`reference_*_urls`, `duration`, `resolution`, `aspect_ratio`, `generate_audio`,
`seed`). The wrap derives `task_type` from the connected media and nests the
settings in `video_config`.

- MiniMax H3 offers 480p, 768p and 1440p. MachGen marks 1080p private, and
  `@apicity/cost` publishes no 1080p rate. 1440p and first-plus-last-frame
  runs stop at 15 seconds. A lone last frame is sent with `keyframe_indices: [-1]`.
- Reference lists use the apicity schema caps (9 images, 3 videos, 3 audio
  clips), although MachGen's contract allows more for Seedance 2.5 and Wan 3.0.
- Wan 3.0 always sends the documented `aspect_ratio: "adaptive"`, `fps: 30`,
  `audio: true`, because MachGen rejected requests without them at zero charge.
- Prompts name references in plain words (`natural_strip_frames`). Videobook
  sends no subject maps, so MachGen's `@handle` validation does not apply.
- MachGen has no per-task web page, so provider status shows the task id
  without a link. The client raises timeouts and aborts as `MachGenError` 408
  and 499, so polls keep a task on 408, 429 and 499 and fail it on other 4xx.

**0.19.0 (2026-10-26, vb-q375).** `@apicity/machgen` 0.19.0 lists 28 video
models and publishes per-model grids (`MACHGEN_VIDEO_GRIDS`,
`MACHGEN_VIDEO_UPSCALE`) that `MachGenGenerateRequestSchema` now enforces with
MachGen's own 400 wording. Videobook still catalogs the six models above. All
1,725 combinations of their task types, resolutions, aspect ratios and
durations pass the new checks, except the 72 that Videobook's own guards
already refuse (1440p or first-plus-last-frame H3 runs over 15 seconds, and
Seedance 2.5 `-1` reference-video edits at a fixed aspect ratio). The other 22
models, including the UPSCALE task type, are not catalogued (vb-tutc), and
`machgen.test.ts` names them so the next apicity model needs a decision.
`reference_video_start_secs` became `number[]`, but Videobook never sends it.
Estimates follow the 0.19.0 pricebook through `@apicity/cost`. An H3 run with
first and last frames is now priced at the image-to-video rate, 0.035 USD/s
at 480p instead of 0.05. Every model that takes a reference video bills its
seconds on top of the output, so Wan 3.0 references with a video now cost
more; Videobook already passes `costHints.inputDurationSeconds` for connected
reference videos. The 0.19.0 grid lists 1080 for H3, but the pricebook still
has no 1080p rate, so the catalog keeps leaving it out. Grok Imagine Video 1.5
was already priced at 1080p in 0.18.1.

**Every generation model (2026-10-27, vb-tutc).** Videobook now catalogs all
24 MachGen generation models. The four Topaz upscalers stay out: Topaz bills
vendor credits that depend on the source, so `@apicity/cost` fails closed on
them, and `machgen.test.ts` names them so a new apicity model still needs a
decision. `server/src/media/machgen.ts` reads heights, durations, aspect
ratios, end-frame and lone-end-frame support and reference caps from
`MACHGEN_VIDEO_GRIDS`. Its hand table keeps only what the grids leave out, from
the model capability contract in the machgen.ai/generate bundle served on
2026-10-27:

- The `generate_audio` toggle (`supportsAudio`), `seed` (`supportsSeed`),
  prompt limits, and which tasks need a prompt (`requiresPrompt`; text to video
  always does). Seedance 2.0 Fast and Mini, MiniMax H3 and H3 Turbo need one
  for every task, and Vidu Q4 Preview for references only.
- Private heights. MiniMax H3 and H3 Turbo list 1080p, but MachGen answers 403
  to accounts without access and the pricebook has no rate, so both leave it
  out.
- The reference kinds HappyHorse 1.0 and 1.1 take (images), which the grids do
  not check.
- Wan 3.0's fixed `aspect_ratio: "adaptive"`, `fps: 30`, `audio: true`.

Each model offers the union of its task grids' heights and durations, and the
first non-empty aspect list among text, reference and image to video. Guards
refuse what a task's own grid lacks. Vidu Q3 Pro takes references only at 540p
and 720p, so its References mode defaults to 720p and refuses 1080p. A task
whose grid lists no aspect ratio follows the image (the field is omitted). One
that lists only `adaptive` gets `adaptive`, as Seedance 2.5 frames already did.
A test builds every offered combination of task inputs, resolution, aspect
ratio, duration and audio for all 24 models: 36,057 of them. The 34,273 that
Videobook's guards let through all pass `MachGenGenerateRequestSchema` 0.19.0
and price from `@apicity/cost` with no warning (except `-1` lengths, which
MachGen bills by the generated length). The guards refuse the other 1,784:
1,620 MiniMax H3 runs over 15 seconds at 1440p or with both frames, 36
Seedance 2.5 `-1` reference-video edits at a fixed aspect ratio, and 128 Vidu
Q3 Pro reference runs at 1080p.

Models MachGen hides from its own picker (`hideInGeneratePicker`: Wan 2.2
A14B, Vidu Q3 Turbo, Q3 Pro, Q3 and Q3 Pro Fast) or marks private (Vidu Q4
Preview) are `hidden` entries, reachable through `generate_video` and
`list_generation_models` with `include_hidden`. The other twelve are in the
picker: LTX 2.3 Pro, MiniMax H3 Turbo, Seedance 2.0 Fast and Mini, Kling 3.0
and 3.0 Omni, Veo 3.1 and 3.1 Fast, Pixverse V6 and C1, HappyHorse 1.0 and
Grok Imagine Video.

Kling 3.0 Omni takes multi-shot settings: `shot_type` `intelligence` lets the
model plan the shots, and `customize` sends `multi_prompt` (up to 6 shots of up
to 512 characters) with `shot_durations`, which must add up to `duration`
(MachGen's own UI sends their sum as `duration_secs`). Kling 3.0's
`negative_prompt` is not offered: MachGen's UI always pairs it with a
`guidance_scale` whose default the contract does not publish. Kling elements
need ids from a Kling elements library, so they are not offered either. Neither
is Seedance 2.0's `bitrate_mode`.

`@apicity/cost` 0.19.0 priced MiniMax H3 Turbo at its first promotional rate,
0.01 USD/s, which ended 2026-11-01T06:59Z. MachGen then started a second
promotion, 0.015 USD/s (25% off the 0.02 USD/s list price) until
2027-01-01T07:59Z, and `@apicity/cost` 0.24.0 prices Turbo at that rate (§48).
MachGen's public pricebook names the model `MiniMax-H3-MultiMax`. Its four
Turbo rows still read 0.015 USD/s at 17:04Z on 2026-11-01, and Videobook's
Turbo estimates match them (vb-8wxx). Apicity `ac-2atk8i` tracks the move back
to the list price. Vidu Q4 Preview takes MP3 audio references of 3-12 s only;
Videobook checks the lengths but does not convert other formats.

**MiniMax H3 2K regeneration (2026-10-27, vb-s91f).** `machgen:MiniMax-H3/upscale`
is the H3 UPSCALE task as an `upscale_video` entry. It takes one connected book
video and re-renders it at 1440p from its original prompt and inputs. Before
any request, `server/src/media/generation-source.ts` reads that video's
`provider-task` record and `generation-payload`. It refuses the video unless
MachGen generated it with MiniMax-H3 at 768p for 5-15 seconds (MachGen's
`sourceRequirement`), and refuses URLs and videos still generating. An
accepted source becomes its MachGen asset URL with a `#t=0,<seconds>` media
fragment. That URL is never fetched or uploaded: the wire turns it into
`src_task_ids: [<task id>]` with `video_config: {height: 1440, duration_secs:
<seconds>}`, the shape of the ac-ks4no2 quote probes. The same seconds go to
`costHints.inputDurationSeconds`, so the estimate is 0.05 USD/s on the source
length twice (in and out) with no warning. The tool check, the job, cost
estimates and both notebook preview paths resolve the source the same way.
The entry is hidden, because MachGen's own picker offers the upscale only for a
qualifying source and Videobook's picker filters by media kind alone.

---

## 45. (gap) Fal queue status and result have no endpoint catalog rows — RESOLVED in 0.18.1

Videobook polls fal queue jobs with `v1.queue.status` and `v1.queue.result`
(`server/src/jobs/_image-edit-adapter.ts` and
`server/src/tools/reconcile-project-work.ts`), and HAR capture names each call
by that SDK dot path. The SDK sends
`GET https://queue.fal.run/{endpoint_id}/requests/{request_id}/status` and
`GET https://queue.fal.run/{endpoint_id}/requests/{request_id}`, but the 0.18.0
endpoint catalog (`scripts/endpoint-docs.tsv`, bundled with `@apicity/cli`) has
no fal row for either. Its only queue row is `v1.queue.submit`.
`apicity har report` resolves a capture only when its endpoint equals a
catalog dot path, so it lists every fal poll as an unresolved `not-in-catalog`
call, and a poll that fails with a provider error never reaches the report's
outcome counts or provider errors.

An offline reproduction with four stubbed captures (submit, status, result and
a 422 status poll) gives one resolved call and three unresolved calls under the
0.18.0 CLI. With the two rows added to a scratch copy of its catalog, all four
calls resolve and the 422 counts as a provider error.

Videobook keeps the SDK names rather than renaming the captures to a path the
catalog does not contain. Apicity `ac-8zeblu` asks for `v1.queue.status` and
`v1.queue.result` rows. Once a release ships them, vb-7871 checks that fal
polling captures resolve in `apicity har report` and marks this section
resolved.

**Resolved in 0.18.1 (2026-10-25, vb-7871).** Apicity 0.18.1, installed
since Videobook 0.3.1, ships both rows: the `@apicity/cli` 0.18.1 catalog lists
`v1.queue.status` and `v1.queue.result` (`ac-8zeblu`) along with the other fal
SDK methods written as method shorthand (`ac-3ba9xb`). The fal requests
Videobook sends are unchanged. The same offline reproduction under the 0.18.1
CLI (`apicity har report <dir> --no-baseline --json`) gives 4 calls (3 ok,
1 provider error), 0 unmatched exchanges and 0 unresolved calls, and the 422
poll is listed under `v1.queue.status` provider errors with the field
`request_id`. `server/src/har-capture.test.ts` checks the capture names and
outcomes against the released rows. The submit row's path is a single
`{endpoint_id}` placeholder, which `findMatchingRow` cannot match against a
multi-segment endpoint id, so the report, like the test, attributes a submit
capture as the capture's only entry.

**Strict in 0.19.0 (2026-10-26, vb-q375).** `@apicity/har` 0.19.0 gives
`findMatchingRow` a third pass in which fal's `{endpoint_id}` spans whole
path segments (`ac-bynay5`), and `apicity har report` counts a full-URL
match, spanning or not, as `strict`. The same four captures at
`https://queue.fal.run` report 4 calls (3 ok, 1 provider error), 0 unmatched
exchanges and 0 unresolved calls under both CLIs. Under 0.18.1 `matchedBy`
splits them into `soleEntry` 1 (submit) and `lenient` 3 (the polls); under
0.19.0 all four are `strict`. The 0.18.1 report also listed the successful
submit under schema too strict (`endpoint_id` and `input` missing, `prompt`
unknown), because it validated the wire body against the whole request
schema; the 0.19.0 report checks the annotated input and finds nothing
(`ac-dvsxwf`). `server/src/har-capture.test.ts` now sends its fal calls to
the real queue host through a stub fetch and requires each exchange to match
its row through the full URL, with no sole-entry fallback. A capture made
against a local base URL still matches only leniently, because the strict
passes compare the host.

---

## 46. (decision) KIE 0.19.0 schema default changes — DECIDED 2026-10-26

`@apicity/kie` 0.19.0 changes two schema defaults, and Videobook fills omitted
fields from the schema because `buildWireRequest` sends the parsed request.
Each field was audited across the catalog entry, `list_generation_models`
and the job paths (`generate_video`, notebook cells, chains and
chat routing, which drops unrequested settings so the defaults apply).

- `bytedance/seedance-2-5` `generate_audio` now defaults to `false`; KIE's
  own default when the field is omitted is still `true`. Videobook keeps
  `true`: the catalog entry spreads `LIGHTNING_VIDEO_OPTIONS`, whose
  `generate_audio: true` is a Videobook product setting, so every catalog
  request (text, frames, references and the v2v edit) still sends `true`,
  and the option still describes `true`. The notebook
  animate branch already sets the field explicitly. Nothing changes for
  users.
- `grok-imagine-video-1-5-preview` `nsfw_checker` now defaults to `false`,
  the default KIE's docs and live model schema give, and Videobook follows it.
  Videobook 0.3.1 sent `true` only because the 0.18.1 schema disagreed with
  KIE. Every other KIE video model in the catalog that takes the field
  (Seedance 2.5 and its draft completion, the `grok-imagine/*` slugs and both
  Wan 3.0 models) already sends `false`. A request can still pass
  `nsfw_checker: true`, and chat routing keeps the setting when the request
  asks for safety filtering.

The same release adds the preview's 1080p tier (one `image_urls` entry,
0.04 USD/s). The preferred-defaults rule picks the highest resolution, so
the preview now defaults to 1080p as `grok-imagine/image-to-video` already
does. A request with more than one image needs 480p or 720p, and the
schema refuses it locally before any spend. `kie-0190.test.ts` and
`generate-media.test.ts` pin these values.

## 47. (decision) Apicity 0.23.1 media additions — DECIDED 2026-11-01

- xAI's shared `v1.videos.generations` schema now offers 1080p, `last_frame`,
  `keyframes` and 14 reference images for every model id. Videobook keeps
  `grok-imagine-video` at its documented 720p ceiling (pinned default) and
  seven references (`isXaiGrokImagineVideoLegacyModel`), and gives it no
  last-frame slot. `grok-imagine-video-1.5` gains a last-frame slot in its
  Frames mode, and its References mode defaults to 720p, xAI's limit for
  reference-to-video. `grok-imagine-video-1.5-lite` takes text or a first
  frame only, as its model page lists.
- `xai:grok-imagine-image-2.0` calls xAI directly: no connected image posts
  to `v1/images/generations`, one to five post to `v1/images/edits`, and the
  synchronous response is stored like Alibaba's. Tests point the adapter at
  a local stub through `configureProviderEndpoints({ xaiBaseURL })`.
- `machgen:MiniMax-H3/sharpen` is a SHARPEN task. MachGen refuses public
  URLs, so like the 2K regeneration it takes only a MiniMax-H3 video MachGen
  generated (480p or 768p, 1-30 s) by task id, sends the source's height,
  and is priced on the source's seconds once.
- MachGen's five image models (GPT Image 2, 2.5 Sunburst and 2.5 Flare,
  Nano Banana 2 and 2.1) are catalog entries since vb-r5ykt: a prompt alone
  sends T2I, connected images send I2I as `src_image_urls`. Apicity publishes
  no image grid, so the sizes come from MachGen's capability contract (the
  www.machgen.ai/generate bundle). GPT Image models take one of 22 fixed
  `width`×`height` sizes, picked by aspect ratio and a 1024p/1080p/2048p/4096p
  tier (1080p and 4096p only at 16:9, 9:16 and 21:9); Nano Banana sends
  `height` 1024/2048/4096 (1K/2K/4K) with one of nine aspect ratios. Only GPT
  Image 2 offers `quality` (high is `STANDARD`, low is `EXPRESS`) and only
  Nano Banana 2 a seed. Completion downloads the task asset like a video and
  names the file from its PNG, JPEG or WebP signature. MachGen takes 16 (GPT)
  or 14 (Nano Banana) edit images, but apicity caps `src_image_urls` at 9 for
  every task, so Videobook offers 9.
- fal GPT Image 2 and 1.5 are hidden twins (GPT Image 2.5 is the default);
  the frontier listing still shows the ranked ones.

## 48. (decision) Apicity 0.24.0 MachGen edit caps and MiniMax H3 Omni — DECIDED 2026-11-01

Only `@apicity/machgen` and `@apicity/cost` changed in 0.24.0; the other
packages moved version only.

- `MachGenGenerateRequestSchema` no longer caps `src_image_urls` at 9 for
  every task (apicity `ac-b9b7kw`). The new `MACHGEN_I2I_MAX_IMAGES` export
  holds MachGen's edit limits, 16 for GPT Image 2, 2.5 Sunburst and 2.5 Flare
  and 14 for Nano Banana 2 and 2.1, and the refinement checks I2I against it.
  Videobook's image slots read those caps, so they take 16 or 14 edit images
  (vb-5rgsx). This replaces the 9-image note in §47.
- The refinement still refuses more than 9 images on a video task, but that
  ceiling is not exported and the field itself no longer carries it. So
  `server/src/media/machgen.ts` caps reference images at 9 itself wherever a
  model's R2V grid publishes no image cap (Seedance 2.5, Wan 3.0, Vidu Q4
  Preview, HappyHorse 1.0 and 1.1). Without it those slots would accept any
  number of images and fail only when the request is built.
- `MiniMax-H3-Omni` is a new reference-to-video model. MachGen keeps it out
  of its own picker (`hideInGeneratePicker`), so it is a `hidden` entry. Its
  grid allows 768p, 1-15 seconds, `adaptive` plus six aspect ratios, and up
  to 9 images, 3 videos and 3 audio clips (12 in all). It needs an image or
  a video. The contract adds audio, a seed and a required prompt of up to
  65,535 characters. Video and audio clips get the H3 window (2-15 s, 15 s in
  all). It is priced at 0.02 USD/s, with reference-video seconds billed on
  top. The combination sweep now builds 36,687 requests. The 34,903 the guards
  allow pass the schema and price without warnings. These include all 630
  Omni requests.
- `@apicity/cost` prices MiniMax H3 Turbo at 0.015 USD/s, the 25% promotion
  that runs until 2027-01-01T07:59Z (list 0.02). This ends the half-price
  estimates §44 warned about.

---

| Status       | Sections                                                            | What Videocity still carries                           |
| ------------ | ------------------------------------------------------------------- | ------------------------------------------------------ |
| **RESOLVED** | §36 MiniMax H3 reference clip bounds (upstream constant)            | catalog rule reads the apicity constant (vb-6rct)      |
| **RESOLVED** | §38 KIE Qwen 2.1 cost slugs/pricing                                 | catalog defaults and rates read from apicity           |
| **RESOLVED** | §39 xAI realtime force_message / audio.output.speed                  | typed activation event; xAI speed pinned to 1          |
| **RESOLVED** | §40 Seedance 2.5 frame aspect ratio                                 | adaptive `frameOptions` and mode-aware controls        |
| **RESOLVED** | §41 dynamically billed fal endpoints                                | historical average per call when `FAL_ADMIN_API_KEY` is set (vb-x1xh); H3 Max per-second floors shown as "at least" (vb-vlrsh) |
| **BY DESIGN**| §41 Seedance requests the local formula cannot fix                  | 2.0 US r2v without `video_urls`; 2.5 draft completion without the draft's ratio and duration |
| **QUIRK**    | §42 fal 0.15.0 request shapes                                       | catalog modes, refs, defaults, `vidu` dialect          |
| **DECIDED**  | §43 hidden fal twins and draft completion                           | `hidden` catalog entries                               |
| **QUIRK**    | §44 MachGen 0.17.0 request shapes                                   | grid-derived specs plus a capability table in `server/src/media/machgen.ts`; H3 2K regeneration from a connected source (vb-tutc, vb-s91f); Topaz sources in §51 |
| **RESOLVED** | §45 fal queue status/result catalog rows (`ac-8zeblu`, 0.18.1)      | none; captures keep the SDK dot paths (vb-7871); strict matching in 0.19.0 |
| **DECIDED**  | §46 KIE 0.19.0 default changes                                      | Seedance 2.5 audio on through the catalog defaults     |
| **DECIDED**  | §48 MachGen 0.24.0 edit caps and MiniMax H3 Omni                    | 9-image reference ceiling where an R2V grid has none; hidden H3 Omni entry |
| **DECIDED**  | §50 WaveSpeed 0.27 reference and edit endpoints                     | Aleph 2 keyframe roles; plain-word references for Gemini Omni, Grok and Kling o3 |
| **DECIDED**  | §51 MachGen native upload for local Topaz sources                   | owned outputs by task id, other book videos under 32 MiB by `@input/` upload |
| **DECIDED**  | §54 Apicity 0.27.3 fal additions and frontier refresh               | raster-only GPT Image 2.6 output, markup or mask, 10 s Gemini Omni 1.2 end-frame cap |
| **DECIDED**  | §56 Apicity 0.28.1 WaveSpeed and MachGen additions                  | WaveSpeed image entries, mask or markup, SkyReels fast mode without sound, MachGen 2.6 quality tiers |
| **DECIDED**  | §57 Nunchux provider (apicity 0.28.1)                               | 7 priced models; 12 unpriced ids left out; inline Nano Banana images; Seedance frame-ratio hint |
| **DECIDED**  | §60 Apicity 0.31.1 model coverage and pricing | Seedance Flash provider differences, dynamic frame pricing and higher resolution tiers |
| **DECIDED**  | §62 Apicity 0.32.0 models, Sol Standard rates and boards | WaveSpeed spicy variants and newly priced unlisted Nunchux models left out; 1080p defaults on new 4K tiers |
| **OPEN**     | §64 Apicity 0.32.1–0.32.3 image endpoints | 17 new endpoints or models not catalogued, 11 of them frontier gaps on the 2026-12-04 boards |
| **RESOLVED** | §3, §11, §22–24, §26, §28, §30–32, §34–35                          | adopted upstream contracts; local workarounds deleted  |
| **RESOLVED** | §1–2, §4–7, §9–10, §12–13, §19–21, §25, §27, §29              | no local shim                                          |
| **N/A**      | §33 ElevenLabs MCP metadata                                         | `@apicity/mcp-server` not installed                    |

**Deliberate product quirks (not Apicity defects):** §8 table and §42 fal request shapes. The §2 Grok
`spicy` filter and the §23 `return_byteplus_urls` omission ended with the
per-model tools (d8814110).

**Upstream verification:** The §3 Qwen edit key note was
checked against fal's live OpenAPI on 2026-10-17: the apicity key is correct.

**0.11.0 Wan 3.0 / Qwen 3 update (2026-08-25, vb-2erh):** all Wan 2.x surfaces
are retired (§5, §26, §28 updates above). Wan 3.0 + Prime ship via six fal
tools and two kie omni tools with the kie picker route primary; native
DashScope video is deliberately dropped (§37). Qwen Image 3 edit ships via
`generate_fal_qwen_3_0_edit_image`; like base Wan 3.0 it is upstream
dynamic-pricing, so it has no cost adapter (§26 update).

**0.15.0 update (2026-10-17, vb-kqzp):** all 13 Apicity packages resolve
0.15.0; OpenAI, xAI, X and Dropbox are vendored as the published tarballs plus
their unchanged patches. The 32 new fal image and video endpoints are catalog
entries, 24 of them in the picker (§41–§43). The fal audio, 3D, robotics and
routing endpoints new in 0.15.0 (Mureka, Mirelo SFX audio, VEED Clean Audio,
Grok Voice, Meshy 6 Lite Retexture, FLUX.3 Action SO-101, OpenRouter decisions)
are not catalogued.

**Upstream tracking (2026-10-17):** apicity epic `ac-j3d6ki` carried the open
asks: `.1` Bria sample-photo default (§42), `.2` MiniMax H3 clip window (§36),
`.3` fal Seedance estimates and `.4` the other unpriced fal endpoints (§41),
`.6` missing `MODEL_DISPLAY` names (§42), and `.10`–`.12` publishing the OpenAI
and xAI realtime transports (with §39's types) and the X and Dropbox changes
Videobook vendored. All of them shipped in 0.16.0 and 0.16.1.

**0.16.1 update (2026-10-17, vb-leqo):** all 13 Apicity packages resolve 0.16.1
from npm, and the four vendored archives, their patches and revision notes are
deleted. Adopted upstream contracts: the OpenAI `./realtime` and xAI
`./realtime` transports, X post metrics, Dropbox upload sessions, typed xAI
`force_message` and `audio.output.speed` (§39), `MODEL_DISPLAY` names for the
fal entries (§42), and the schema's required Bria `image_url` (§8, §42).
The §36 clip window is enforced from the apicity constant (vb-6rct). Usage
rows stamp the installed `@apicity/cost` version in `pricingVersion` instead of
a hard-coded `apicity-0.15.0`. No vendored Apicity patch remains. Dynamically
billed fal endpoints use fal's historical average per call when
`FAL_ADMIN_API_KEY` is set (§41, vb-x1xh). Seedance 2.0 US reference-to-video
without `video_urls`, and Seedance 2.5 draft completion without the draft's
ratio and duration, stay on the local formula.

**0.17.0 update (2026-10-23, vb-9sht):** all 13 Apicity packages resolve 0.17.0,
and `@apicity/machgen` adds six MachGen video models as provider tasks (§44).
KIE adds `bytedance/seedance-2-5-draft`, catalogued and visible because the KIE
Seedance 2.5 model now has the `draft` option that creates its drafts. A draft
rendered in the same book supplies the completion's billed seconds; otherwise
the estimate stays at $0 with the upstream warning. KIE's new chat models
(`gpt-6-1-sol`, `claude-haiku-5-5`) do not apply: Videobook chat routes through
OpenAI (vb-ga0z). KIE Seedance 2.5 rates moved to the 2026-10-22 price page.

## 49. (adoption) Apicity 0.27.0 actual costs and forecasts

Provider usage no longer maintains token rates or currency conversion arithmetic.
Apicity owns cache-write pricing, xAI ticks, KIE credits, transcription seconds,
and ElevenLabs cost headers. ElevenLabs character-cost credits remain unpriced
when no USD charge can be derived because credit value depends on the plan.
The engine stores prompt-free extracted actuals across submit and poll responses.
Dynamic fal terminal units use the pricing resolver's `unitQuantity`; before
completion the historical per-call estimate remains advisory. Missing admin
credentials keep measured units unpriced.

`estimate_cost` and its run-plan caller use `estimateEndpoint` forecast mode for
rewrite, analysis and chat text calls. Forecast warnings identify the assumptions;
these estimates exclude media tokens, tool calls and conversation history.
Alibaba HTTP exchanges pass their actual URL so unknown deployment scopes fail
closed. The application Alibaba adapter uses the provider's default base URL.

The retired fal Sora 2 entries are removed from the catalog. Wan video edits
require source duration; fal Grok extensions require source duration and
resolution. Missing hints produce the upstream unavailable warning.

Reconciliation changes in book-usage fixtures: GPT-4o's 1,200 input tokens
(including 200 cached) and 300 output tokens now cost $0.00575 rather than
$0.006; five ElevenLabs multilingual-v2 characters now estimate $0.0004 rather
than $0.0006. Synthetic generic `cost_usd` fixtures use documented fal `usage.cost`
and xAI ticks instead. A loopback Alibaba host without a deployment scope is
unpriced instead of assuming a region.

The queued Kling 3.0 motion-control fixture at 720p now uses the upstream
November 5 rate of $0.1135 per second, so six seconds cost $0.681 instead
of $0.60.

Apicity 0.27.1 resolves follow-up `ac-iikgzi`: `extractActual` now retains
cached audio and image counts and prices complete OpenAI realtime usage by
modality. Videobook normalizes realtime detail-container names and uses that
upstream calculation. Incomplete usage remains unpriced with the upstream
warning when the missing modality counts cannot be inferred safely.

The transcription fixture now prices the provider-reported one-second duration
instead of the slightly longer local MP3 probe duration. Reported usage takes
precedence over a pre-call duration hint.

The nine WaveSpeed reference/edit endpoints introduced in 0.27.0 were listed
as explicit frontier catalog gaps by this pricing adoption, which added no
generation tools. §50 catalogs them.

## 50. (decision) Apicity 0.27 WaveSpeed reference and edit endpoints — DECIDED 2026-11-09

`server/src/media/wavespeed.ts` now catalogs all 32 WaveSpeed submit methods
`@apicity/wavespeed` 0.27.1 publishes (vb-n2t2z), and the nine WaveSpeed rows
left `FRONTIER_CATALOG_GAPS`: HappyHorse 1.0 edit, HappyHorse 1.1 references,
Wan 2.7 edit, Seedance 2.0 references and edit, Gemini Omni 1.1 Flash
references, Kling o3 Pro edit, Runway Aleph 2 and Grok Imagine Video 1.5
references. Catalog ids are `wavespeed:<pricing key>`, the path after
`/api/v3/`.

- `images` lists (HappyHorse, Gemini Omni references, Kling o3) fill the image
  role like `reference_images`. HappyHorse 1.1 and Grok references require at
  least one image, as their schemas do.
- `runwayml/aleph-2` has no task segment, so its entry declares `edit_video`.
  Videobook takes its keyframes as roles: a first frame, a last frame and up to
  five keyframes with a `timestamp_s` item param, five in all. The request
  sends them as `keyframe_images` with `keyframe_positions` `first`, the time
  as a decimal string such as `2.5`, and `last`. A keyframe without a time is
  refused, because the source length that would place it is unknown when the
  request is built.
- HappyHorse 1.1 references write `[Image N]` (`brackets`) and the HappyHorse
  1.0 edit names the source video and reference images in words
  (`happyhorse_edit`), as on KIE and fal. Seedance 2.0 uses the `seedance`
  dialect. Gemini Omni (`<IMAGE_REF_0>`), Grok (`<IMAGE_0>`) and Kling o3
  (`<<<image_1>>>`) document their own markers. These entries first used
  plain words like their fal siblings; §52 switched both hosts to the
  markers. Kling o3 uses the `kling30` prompt guide.
- Edits bill the source clip's seconds and Seedance 2.0 references their
  reference videos' seconds. Both come from `costHints.inputDurationSeconds`,
  which estimates and jobs read from connected book videos; a remote URL leaves
  the estimate unavailable with Apicity's warning.
- Schema descriptions also give clip limits (Aleph 2-30 s, Kling o3 3-15 s,
  Gemini Omni references at most 3 s each, Seedance 2.0 references 15 s in
  all). Like the other WaveSpeed entries, Videobook leaves them to WaveSpeed's
  own validation.

The KIE Seedance 2, KIE Gemini Omni Flash 1.1, KIE Wan 2.7 video edit and
Alibaba Wan 2.7 video edit frontier rows remain explicit gaps.

## 51. (decision) MachGen native upload for local Topaz sources — DECIDED 2026-11-09

`@apicity/machgen` 0.27.1 adds `api.v0.upload` (apicity `ac-e9c277`, PR #652):
a multipart `POST /api/v0/upload` that answers an `artifact_path`, which an
UPSCALE request names as `@input/<artifact_path>` in `src_video_urls`. MachGen
refuses public URLs as Topaz sources (its free quote answered 400 and generate
500 to them), so before vb-2fzbj Topaz upscaled only MachGen's own outputs.

- A connected book video that MachGen generated and nobody has edited still
  goes by `src_task_ids`, with no upload.
- Any other book video, including a MachGen output edited since it was
  generated, is uploaded by the Topaz adapter (`machgenAdapterFor` in
  `server/src/media/adapters/machgen.ts`) when the job runs, and the request
  sends `src_video_urls: ["@input/<artifact_path>"]`. The upload reuses the
  shared upload preamble (video bytes unchanged, a SHA-256 file name), allows
  five minutes and follows the job's abort signal. There is no free-host
  fallback: a refused upload fails the job before any generate call. Other
  MachGen models keep sending their image and reference media as public URLs.
- Apicity's upload is small-file multipart only, and MachGen's own Python
  client switches to another method above 32 MiB, so the tool, estimates and
  previews refuse a source of 32 MiB or more before any MachGen call.
- Previews show the source as a resolved-later placeholder in
  `src_video_urls`. `@apicity/cost` has no Topaz rates, so Topaz estimates
  come from MachGen's free quote (§53); an upload source can only be quoted
  after its upload, when the job submits. A completed upscale's usage row
  still takes MachGen's billing receipt (see the usage notes at the top).
  Uploads are not recorded as usage. MachGen states no upload price, and the
  upstream probe saw no charge.

Acceptance (2026-11-09, one authorized live check, no generation): a 2 s
540×960 H.264 book video of 332,210 bytes went through the source resolver,
the Topaz adapter's upload and the wire builder. MachGen answered an
`@input/` artifact path, and its free quote priced the resulting 1080p
`Topaz-Video-Precision` UPSCALE at 149,000 micro-USD.

The MiniMax H3 2K re-render and sharpen still take only MachGen's own H3
outputs (§44).

## 52. (decision) Provider reference markers for Gemini Omni, Grok 1.5 and Kling o3 — DECIDED 2026-11-09

Gemini Omni, Grok Imagine Video 1.5 and Kling o3 document inline markers that
tie a prompt phrase to one connected reference. Videobook now writes them
(vb-12c27). Every host of a family switched together, and each entry uses the
syntax its own contract names:

- Gemini Omni references use `gemini_omni`: `<IMAGE_REF_0>` and
  `<VIDEO_REF_0>`, numbered from 0 per kind in array order. Entries:
  `fal:google/gemini-omni-flash/reference-to-video`,
  `fal:google/gemini-omni-flash/v1.1/reference-to-video` and
  `wavespeed:google/gemini-omni-1.1-flash/reference-to-video`.
- Grok Imagine Video 1.5 references use `grok`: `<IMAGE_0>`, numbered from 0.
  Entries: `fal:xai/grok-imagine-video/v1.5/reference-to-video`,
  `wavespeed:x-ai/grok-imagine-video-v1.5/reference-to-video` and the
  References mode of `xai:grok-imagine-video-1.5`.
- The WaveSpeed Kling o3 edit, `wavespeed:kwaivgi/kling-video-o3-pro/video-edit`,
  uses `kling_omni`: `<<<image_1>>>` and `<<<video_1>>>`, numbered from 1.
- fal's Kling o3 references and edits
  (`fal:fal-ai/kling-video/o3/4k/reference-to-video`,
  `fal:fal-ai/kling-video/o3/pro/reference-to-video` and
  `fal:fal-ai/kling-video/o3/pro/video-to-video/{edit,reference}`) use
  `seedance`: `@Image1` and `@Video1`, as fal documents and as fal's Kling v4
  entries already write.

Notes:

- Why: each contract names its marker as the way to refer to a reference
  ("Refer to images as <IMAGE_REF_0>", "Tag references as <IMAGE_0>",
  "Refer to images as <<<image_1>>>", "Reference the video as @Video1"). A
  phrase such as "reference image 1" leaves the binding to the model, and
  beside 0-based markers it can read as the second image. Videobook already
  writes markers wherever an endpoint documents them (Seedance, HappyHorse
  1.1, Vidu, Kling 4.0, fal Kling v4). Notebook prompts keep their
  provider-neutral slot mentions (`@image1`), so only the provider prompt
  changes.
- fal's v1.1 Gemini Omni contract says only that reference media precedes the
  prompt in list order. Videobook sends the same tags there, because fal's v1
  contract and WaveSpeed's 1.1 contract both document them for the model.
- The new dialects rewrite only image and video references. Frames, keyframes
  and audio keep their natural phrases, so the xAI entry's Frames and Edit
  modes read as before. Under `seedance`, fal's Kling o3 references drop frame
  mentions, as fal's Kling v4 references do; the frames still ride
  `start_image_url` and `end_image_url`.
- Not switched: Gemini Omni image-to-video and edit endpoints, Grok 1.5
  image-to-video endpoints, and MachGen's Kling o3 and Grok 1.5 document no
  markers. Grok's unversioned endpoints are outside the 1.5 contracts (fal's
  hidden `xai/grok-imagine-video/reference-to-video` examples use `@Image1`).
  Kling o3 elements (`@Element1`, `<<<element_1>>>`) stay out, because
  Videobook sends no elements.
- Evidence is offline: the Apicity 0.27.1 schemas and xAI README quoted
  above, `server/src/media/prompt-dialects.test.ts`,
  `server/src/media/wavespeed.test.ts` and the regenerated generation-input
  goldens. No live generation was run.

## 53. (decision) MachGen Topaz estimates from MachGen's upscale quote — DECIDED 2026-11-09

`@apicity/cost` has no Topaz rates, so every MachGen Topaz upscale used to
estimate at $0 with "model 'Topaz-Video-*' not found in pricing table for
provider 'machgen'", and only the billing receipt recorded its charge.
`resolveMachGenUpscaleEstimate` prices an UPSCALE the table lacks with
MachGen's free `POST /api/v0/upscale/quote`, which creates no task (vb-jftuj).

- Estimates and plans: `estimateGeneration` quotes a Topaz upscale whose
  source is a MachGen output (`src_task_ids`) when `MACHGEN_API_KEY` is set.
  That covers `estimate_cost` and the notebook generation and run plans, which
  call it. A source MachGen must upload has no `@input/` path yet, so its
  estimate stays unpriced with the table's warning.
- Submission: the Topaz adapter quotes every UPSCALE request, owned or
  uploaded, just before `api.v0.generate`, and a priced answer becomes the
  generate call's stored usage quote (`estimateUsd`, beside the actual) through
  `withQuotedEstimate`. The provisional price stays unknown until MachGen's
  billing receipt arrives, as before.
- Priced quotes are kept for five minutes by exact request body (at most 128),
  so a plan's quote is reused when an owned source submits unchanged. Each
  quote waits at most 15 s.
- Failures degrade: without a usable key there is no quote call and the
  warning is unchanged; a refused or malformed quote leaves the unpriced
  warning plus one naming the failure, and the job still submits with the
  stored quote it had before.
- Tests answer the quote from the local MachGen server in
  `server/src/media/machgen.test.ts`; no live quote ran for this change. The
  2026-11-09 acceptance in §51 priced a 2 s 1080p `Topaz-Video-Precision`
  upload source at 149,000 micro-USD, which the fixture reuses.

## 54. (decision) Apicity 0.27.3 fal additions and frontier refresh — DECIDED 2026-11-11

All 17 `@apicity` packages resolve 0.27.3 from npm (vb-4glop). Only
`@apicity/cost`, `@apicity/fal` and `@apicity/machgen` changed beyond their
version. Every `FAL_ENDPOINT_REQUEST_SCHEMAS` entry 0.27.2 published converts
to the same JSON schema in 0.27.3. The 13 new fal endpoints are the only
schema changes, and all of them are catalog entries.

- The frontier registry now holds the 2026-11-11 boards. Seven gaps left the
  registry and `FRONTIER_CATALOG_GAPS`: fal Muse Image text-to-image and edit,
  fal Seedream 5 Pro edit, fal MAI Image 2.5 Pro edit, KIE GPT Image 1.5, KIE
  Gemini Omni Flash 1.1 and OpenAI GPT Image 1.5. The new rows, GPT Image 2.6
  Sunburst and Flare (text-to-image #1 and #3, editing #1 and #2) and Gemini
  Omni Flash 1.2 (text-to-video #6, references #4, video editing #2), map to
  the new entries, so no gap was added. A `hidden` entry is listed only while
  it is ranked, so KIE and fal GPT Image 2 edit, fal GPT Image 1.5 (removed
  2026-12-20 in `vb-32cgn` after fal withdrew the endpoint), KIE
  Seedream 5 Pro edit and fal Wan 3.0 and 3.0 Prime image-to-video leave the
  picker again. The Kie Grok Imagine Video 1.5 preview is on no board now.
- GPT Image 2.6 Sunburst and Flare (`fal:openai/gpt-image-2.6/{sunburst,flare}/{text-to-image,edit}`)
  are visible, since fal is their only host. Their schemas add GIF and SVG
  output with `frame_count`, `frame_duration_ms` and `svg_model`. A completed
  generation is stored under a PNG, JPEG or WebP name
  (`server/src/media/complete.ts`), so a GIF or SVG would be saved as a PNG.
  `server/src/media/wire.ts` therefore offers `output_format` as `jpeg`,
  `png` or `webp` and drops the three animation and vector fields from both
  the input and the request. `markup_image_url`, a transparent PNG of
  annotations that guides an edit of the first image, is a field slot labelled
  Markup next to the mask. Its description says it cannot be combined with
  `mask_url`, which the apicity schema does not enforce, so Videobook refuses
  the pair locally. `reasoning_effort` is offered with the schema default
  `high`. `@apicity/cost` prices these endpoints from fal's token card, which
  no request field fixes, so they are dynamic: the estimate is fal's
  historical per-call average when `FAL_ADMIN_API_KEY` is set.
- Gemini Omni Flash 1.2 (`fal:google/gemini-omni-flash/v1.2/*`) mirrors the
  v1.1 entries for text, frames, references and edits, with clips of 3-15 s
  where v1.1 stops at 10. References use the `gemini_omni` markers of §52.
  The new `extend` entry (`extend_video`) continues a connected video by
  3-10 s; fal returns the source plus the continuation. The new `upscale`
  entry (`upscale_video`) takes no prompt and re-renders a video at 720p,
  1080p or 4K. The image-to-video description caps a clip with an end image at
  10 s, which the schema does not enforce. Videobook refuses a longer one
  locally and pins that entry's default duration to 10 s instead of the
  preferred 12, so a default request with both frames is valid. The
  descriptions also cap edit and upscale sources and each reference video at
  15 s; like v1.1 and the WaveSpeed entries (§50), Videobook leaves those
  limits to fal's validation. All six are dynamic: fal bills seconds of output
  by resolution plus input tokens that no request field measures.
- Seedance 2.0 Mini (`fal:bytedance/seedance-2.0/mini/*`) has three visible
  entries that mirror 2.0 Fast. Its schemas are 2.0 Fast's without
  `bitrate_mode`, at 480p and 720p. `@apicity/cost` prices text-to-video and
  image-to-video at $0.007 per 1,000 tokens. It prices reference-to-video
  only when the references are images alone; a video or audio reference leaves
  the estimate unpriced with Apicity's warning.
- MachGen `MiniMax-H3-Turbo` takes 1-15 s, read from `MACHGEN_VIDEO_GRIDS`.
  The combination sweep now builds 37,191 requests and the guards allow
  35,407. A 1 s 480p clip prices at 0.015 USD under the promotion of §48.
  The five custom-LoRA adapter endpoints (reserve, commit, retrieve, list and
  delete) manage LoRA uploads and are not media generation. Videobook does not
  call them and sends no `adapter` on generate requests.

Evidence is offline: `server/src/media/fal-0273.test.ts`, `frontier.test.ts`,
`machgen.test.ts`, `fal-dynamic-cost.test.ts`, `prompt-dialects.test.ts`,
`tests/v2/generation-field-slots.test.ts`, `tests/v2/generation-frontier.test.ts`
and the regenerated generation-input goldens. No provider was called.

## 55. (decision) Apicity 0.28.0 KIE additions and video-editing ranks — DECIDED 2026-11-13

All 17 `@apicity` packages resolve 0.28.0 from npm (vb-l8470). Only
`@apicity/cost`, `@apicity/kie` and `@apicity/xai` changed beyond their version.
The xai change is the copy of KIE's Midjourney paid-endpoint row, removed with
the withdrawn Midjourney calls (apicity PR 692); Videobook never called them.
Every KIE createTask schema 0.27.3 published (the 162
`MediaGenerationRequestSchema` members, plus the Grok preview, Veo and Suno
schemas) converts to the same JSON schema in 0.28.0, so the 14 new KIE models
are the only schema changes. All 14 are visible catalog entries.

- GPT Image 2.6 Sunburst and Flare
  (`kie:gpt-image-2-6/{sunburst,flare}-{text-to-image,image-to-image}`) mirror
  the fal entries of §54. `server/src/media/wire.ts` drops the GIF fields
  (`size`, `frame_count`, `frame_duration_ms`) and the `svg` author object and
  offers `output_format` as `jpeg`, `png` or `webp`. Kie names the markup image
  `markup`; it is a Markup field slot beside the mask
  (`server/src/media/ref-fields.ts`). Apicity's Kie request schema refuses a
  mask with a markup image, a transparent background outside PNG and WebP, and
  `output_compression` outside JPEG and WebP, so Videobook adds no local rule.
  `complexity` (default high) and `moderation` (default low) pass through.
  `@apicity/cost` prices these models from token usage no request field shows,
  so the estimate is $0 with Apicity's warning until KIE reports the task's
  cost. The fal twins stay visible: both hosts are ranked, and a `hidden` entry
  stays listed while it is ranked, so hiding them under §43 would change nothing
  in the picker.
- Gemini Omni 1.2 Flash (`kie:google/gemini-omni-flash-1-2`) is one model whose
  inputs choose the task, so its entry has four modes: `t2v`, `i2v` (a first
  frame and an optional last frame), `r2v` (up to 6 reference images) and `v2v`
  (one `video_list` source plus reference images, where images plus two per
  video stay within Kie's quota of 7). Clips run 3-15 s; the Frames mode
  defaults to 10 s, the most Kie accepts with a last frame. An edit takes no
  `duration`, because the output follows the source video, and Apicity's schema
  refuses one, so the new `ModeSpec.omit` drops it from the defaults and options
  of the Edit video mode, which also defaults `aspect_ratio` to `auto`. Prompts
  use the `gemini_omni` markers of §52; frames keep their natural phrases. Kie
  bills output seconds by resolution and an edit by its source's length: when
  the active mode sends no duration, the job stores the source length as
  `durationSeconds` (`server/src/jobs/generate-media.ts`), so the pending usage
  row is priced.
- Seedream 5.5 text-to-image, edits of 1-10 images and layer decomposition
  (`kie:seedream/5-5-*`). Prompts take 5-5000 characters, and a transparent
  background needs PNG output (Apicity's schema refuses the rest). Layer
  decomposition bills every returned image plus the source; before the task
  Videobook knows only the `max_images` cap (default 30), so the estimate is
  that upper bound with Apicity's warning, and KIE's reported cost replaces it.
- MiniMax H3 Image text-to-image and edits of 1-16 images
  (`kie:minimax-h3/text-to-image`, `kie:minimax-h3/image-edit`). The edit
  contract names inputs `<Picture 1>`, `<Picture 2>` and so on, so the new
  `minimax_picture` dialect writes those markers. `width` and `height` are not
  offered: Apicity's schema refuses them beside `resolution` or `aspect_ratio`,
  which Videobook always fills (2K and 9:16 by default), so a custom size could
  never be sent. The resolution tier and the aspect ratio size every image.
- Kling 4.0 Flash keyframe-to-video and reference-to-video
  (`kie:kling-4.0/flash-*`), 720p only, 3-20 s. Keyframe-to-video is an
  `image_to_video` entry like its non-Flash sibling: its strict schema takes a
  first frame at most, so it has no last-frame or keyframe slot, and with no
  frame it generates from the prompt. Reference-to-video takes up to 10 images,
  5 videos and the `elements` option, but no standalone `voices`. Its reference
  videos and video elements must total 2-20 s, which Kie checks only when the
  task completes, so Videobook refuses connected book videos above 20 s each or
  20 s together before creating work (`rules.refDurationMs`). It leaves the 2 s
  floor of the total to Kie, because two shorter clips can still reach it. Video
  input bills output plus the longer of output and input seconds, which the
  existing `inputDurationSeconds` hint supplies.
- KIE Image Upscale (`kie:kie/image-upscale`) is an `edit_image` entry with no
  prompt and an `upscale_factor` of 1, 2, 4 or 8 (default 2). KIE bills one tier
  by output pixels, input size times the factor squared, which the request
  cannot show. `resolveGenerationSource` now passes a connected book image's
  stored width and height as `costHints.inputWidth` and `inputHeight`, and the
  usage ledger keeps them (`server/src/provider-usage.ts`), so estimates and the
  pending usage row price the exact tier. A URL or an image without a stored
  size is quoted at the 8K tier with Apicity's upper-bound warning.
- KIE Video Upscale (`kie:video/upscale`) is an `upscale_video` entry with no
  prompt and an output box of `1080P`, `2K` or `4K` (default 4K, the highest).
  KIE bills each source second at the box's rate. The entry sets `outputLength:
  "video"`, so the job stores the source length as `durationSeconds` and the
  pending usage row is priced.
- Frontier: the registry adds KIE routes for GPT Image 2.6 Sunburst and Flare
  (text-to-image #1 and #3, editing #1 and #2), Seedream 5.5 (text-to-image #10,
  editing #6) and Gemini Omni 1.2 Flash (text-to-video #6, references #4, video
  editing #2), all now catalog entries. Apicity PR 691 also lists five KIE
  video-editing routes: Wan 3.0 and Wan 3.0 Prime (#1) and Seedance 2.5 (#4) map
  to existing entries, Seedance 2.0 (#8) stays an existing gap, and Gemini Omni
  1.1 (#5) is a new gap, because KIE serves the newer 1.2 as an entry and 1.1
  edits are catalogued on fal and WaveSpeed. No gap went stale. Kie's Wan 3.0
  schema has no separate source-video field: an edit connects the source as a
  reference video in the References mode, named Video1 in the prompt, so the
  entry gains no edit mode. Seedance 2.5's rank maps to its Edit video mode.

Evidence is offline: `server/src/media/kie-0280.test.ts`, `frontier.test.ts`,
`catalog-contract.test.ts`, `prompt-dialects.test.ts`,
`server/src/media/generate-media.test.ts` (local KIE stub),
`tests/v2/generation-field-slots.test.ts` and the regenerated generation-input
goldens. No provider was called.

## 56. (decision) Apicity 0.28.1 WaveSpeed and MachGen additions — DECIDED 2026-11-19

All 17 `@apicity` packages resolve 0.28.1 from npm (vb-d628g). Only
`@apicity/cost`, `@apicity/har`, `@apicity/machgen` and `@apicity/wavespeed`
changed beyond their version. The 32 WaveSpeed request schemas 0.28.0
published convert to the same JSON schema in 0.28.1, so the 17 new WaveSpeed
endpoints and MachGen's two GPT Image 2.6 models are the only schema changes.
All 19 are visible catalog entries.

- WaveSpeed now serves images. `server/src/media/wavespeed.ts` reads the
  operation from the last path segment: `text-to-image` is `text_to_image` and
  `edit` is `edit_image`, with an image entry's media set to `image`. The image
  entries use the `natural` dialect and their family's prompt guide
  (`gpt_image_26`, `gpt_image`, `nano_banana`, `grok_image`). WaveSpeed's
  `images` list fills the image role. Completion is media-neutral, so a
  finished prediction is stored and processed like any other image, and usage
  is recorded as images.
- GPT Image 2.6 Sunburst and Flare text-to-image and edits
  (`wavespeed:openai/gpt-image-2.6-{sunburst,flare}/{text-to-image,edit}`)
  mirror the fal and Kie entries of §54 and §55. Videobook drops the GIF
  fields (`frame_count`, `frame_duration_ms`) and offers `output_format` as
  `jpeg`, `png` or `webp` (the new `server/src/media/stored-image-formats.ts`,
  shared with `wire.ts`). Edits take 1-16 images plus `mask_image` or
  `markup_image`, now field slots labelled Mask and Markup
  (`server/src/media/ref-fields.ts`). WaveSpeed's description says to use one
  or the other, which Apicity's schema does not enforce, so Videobook refuses
  the pair locally. `quality` defaults to high like the other hosts;
  `complexity` is left to WaveSpeed's default. `@apicity/cost` prices them per
  image by quality and resolution, plus each source image of an edit.
- GPT Image 2.5 Sunburst and Flare and GPT Image 2 text-to-image, Nano Banana
  2.1 text-to-image and edits of 1-14 images (web and image search priced as
  extras), Grok Imagine Image 2.0 text-to-image and Seedream 5.5 edits of 1-10
  images pass WaveSpeed's schemas through unchanged. A Seedream transparent
  background returns a PNG whatever `output_format` says, which WaveSpeed
  documents rather than refuses.
- Gemini Omni 1.2 Flash text-to-video, references and edit
  (`wavespeed:google/gemini-omni-1.2-flash/*`) mirror the 1.1 entries of §50:
  references take up to 10 images and 3 videos named with the `gemini_omni`
  markers of §52, and the edit takes one source video, sends no duration and
  is priced from `costHints.inputDurationSeconds`, which a connected book
  video supplies. The descriptions cap reference videos at 3 s each and the
  edit's source at 10 s; like the other WaveSpeed entries, Videobook leaves
  those limits to WaveSpeed's validation. The edit is on no top-10 board.
- SkyReels V4 text-to-video takes 3-15 s. Its description says `fast` mode
  needs `sound` off, which Apicity's schema does not enforce, so Videobook
  refuses fast mode with sound locally. P-Video 2 Pro image-to-video takes a
  first frame and an optional last frame (the Frames mode), and HeyGen Video
  1.0 image-to-video a first frame; both run 5-15 s.
- MachGen `GPT-Image-2.6-Sunburst` and `GPT-Image-2.6-Flare` use the GPT Image
  2.5 sizes (eight aspect ratios, 1024p-4096p tiers) and up to 16 edit
  sources. MachGen bills them by output tokens from the size and
  `image_output.quality`; with `auto` or no quality it reserves the maximum
  price, and `@apicity/cost` cannot price the request. Videobook therefore
  offers `quality` as low, medium, high, xhigh or max (default high) and sends
  it as `image_output.quality`. The recorded bills price exactly: $0.009345
  for a 1280x720 low generation and $0.156849 for a 720x1280 low edit with one
  source. The image combination sweep now builds 1,004 requests and its guards
  allow 724.
- Frontier: the registry holds the 2026-11-16 boards. The new WaveSpeed and
  MachGen rows map to the new entries. Three gaps left the registry and
  `FRONTIER_CATALOG_GAPS`: KIE Nano Banana 2, Google Flow Nano Banana 2 and
  Google Gemini 3.1 Flash Image, with Nano Banana 2 off the text-to-image
  board. The hidden `fal:fal-ai/nano-banana-2` entry leaves the picker again,
  KIE Seedream 5.5 text-to-image and Runway Aleph 2 lose their ranks, and
  MiniMax H3 is now #3 for references.
- `@apicity/cost` now prices fal MiniMax H3 Max and H3 Max Turbo at the card's
  list rates, so their estimates rise (a 12 s 1080P H3 Max clip from $1.344 to
  $1.92). `@apicity/har` also strips the signed-URL credentials of the other
  storage families from recordings; Videobook's captures go through it
  unchanged. Videobook does not read the CLI discovery `paid` field (apicity
  PR 718): it calls providers through the SDK, its own `paid` names its paid-tool
  gate, and its only CLI references are the `apicity har report` and `har scrub`
  hints.

Evidence is offline: `server/src/media/wavespeed-0281.test.ts`,
`wavespeed.test.ts` (a GPT Image 2.6 edit submitted, polled and stored through
the local WaveSpeed stub), `machgen.test.ts`, `frontier.test.ts`,
`tests/v2/generation-field-slots.test.ts` and the regenerated generation-input
goldens. No provider was called.

## 57. (decision) Nunchux provider from apicity 0.28.1 — DECIDED 2026-11-19

`@apicity/nunchux` 0.28.1 joins the server dependencies, and Nunchux is the
eighth `ProviderId` (vb-bthaa). Its key is `NUNCHUX_API_KEY`, a managed key
(`op://Apicity/NUNCHUX_API_KEY/password` in `.env.tpl`) listed with the other
provider keys in Settings. Without it, generation stops before an asset is
created and Nunchux tasks stay unpolled. Videobook adds no pay gate for
Nunchux, and no preferred default moved to it.

- Scope (mayor ruling on vb-8v36x): every model `@apicity/cost` 0.28.1 prices,
  with every operation its schema allows. That is seven catalog entries, all
  visible, each one model id whose connected inputs choose the task:
  `nunchux:gemini-nano-banana-2.1` (text-to-image and edits of up to 14
  images), `nunchux:wan3.0-video` (text, frames and references),
  `nunchux:wan2.7-videoedit` and `nunchux:happyhorse-1.0-video-edit` (video
  edits), `nunchux:dreamina-seedance-2-5-260628` and
  `nunchux:dreamina-seedance-2-0-260128` (text, frames and references), and
  `nunchux:MiniMax-H3` (text, frames and references). The seven frontier rows
  Nunchux serves map to them, so `FRONTIER_CATALOG_GAPS` holds no Nunchux row.
- Left out: the request schemas also accept `wan3.0-video-prime`, `wan2.7-t2v`,
  `wan2.7-i2v`, `wan2.7-r2v`, `happyhorse-1.1-t2v`, `happyhorse-1.1-i2v`,
  `happyhorse-1.1-r2v`, `happyhorse-1.0-t2v`, `happyhorse-1.0-i2v`,
  `happyhorse-1.0-r2v`, `gemini-3.1-flash-image` and `gemini-3-pro-image`.
  `@apicity/cost` has no Nunchux rate for them and apicity has no recording of
  them, so Videobook could neither estimate nor settle their cost, and a local
  price table is ruled out (vb-9ddrh). They are not catalogued, not even at
  $0. The next adoption that prices them reconciles this gap.
- `server/src/media/nunchux.ts` gives each model one flat input (the prompt,
  `first_frame_url`, `last_frame_url`, `image_urls`, `video_urls`,
  `audio_urls` or the edit's `video_url`, and its options) and builds the
  family's native body: Wan and HappyHorse send `input.media` items with their
  `type` and `parameters` with `watermark: false`; Seedance and MiniMax send a
  `content` list that starts with the text and puts a role on every frame and
  reference. Frames and reference media never mix, a last frame needs a first
  frame, and MiniMax H3 takes at most 12 reference files, as the schema
  descriptions say; Videobook refuses those requests locally. MiniMax H3 sends
  `ratio` only on a text-only body, where Nunchux requires it, and its Frames
  and References modes omit the aspect option. Reference clips follow the
  documented windows (`rules.refDurationMs`): MiniMax H3 2-15 s each and 15 s
  in all, Wan 3.0 reference audio 15 s in all, and a Wan 2.7 edit source of
  2-10 s. Reference caps not in the Nunchux schema come from the same models
  on Kie: Wan 3.0 takes 10 images, 5 videos and 5 audio clips; Seedance 2.5
  30, 10 and 10; Seedance 2.0 9, 3 and 3, for 4-15 s (2.5 runs to 30 s as on
  WaveSpeed). The Wan 2.7 and HappyHorse edits send only the source video,
  the shape apicity recorded.
- Prompts use `natural_strip_frames` like the MachGen multi-task models, the
  HappyHorse edit names its source video (`happyhorse_edit`), Nano Banana uses
  `natural`, and Seedance keeps the `seedance25` and `seedance2` guides.
- Nano Banana 2.1 is synchronous and takes images as base64. Like the
  ElevenLabs video-to-music source, a connected book image travels as an
  `asset://` reference that the adapter reads and inlines at submit; the
  request is then checked against apicity's schema. A URL is refused before
  any work is created. The returned image is stored like any other. The
  resolution is always sent, because omitting `image_size` bills at 4K.
- Wan, HappyHorse, Seedance and MiniMax submissions become `nunchux_media`
  provider tasks. The reconcile poll reads the family's task status, completes
  a succeeded task from its video URL, fails `failed`, `canceled`,
  `cancelled` and `expired` tasks with Nunchux's message, fails on a final
  4xx `NunchuxError` (an unknown task handle answers 401), and keeps polling
  through 408, 429 and 499. A submit error fails the job with the
  `NunchuxError` message, such as `Nunchux API error 401: Invalid or revoked
  API key.` Usage rows link to the task id (`output.task_id` now wins over an
  Alibaba-style `request_id`) and follow the MiniMax `task.status`.
- Costs come from `@apicity/cost`. Wan, HappyHorse and MiniMax reference or
  source videos bill by length, from `inputDurationSeconds`. Seedance with a
  first frame bills by the frame's shape, so for a connected book image
  Videobook passes `costHints.aspectRatio`, the supported ratio (21:9, 16:9,
  4:3, 1:1, 3:4 or 9:16) nearest the image's stored size, and the usage ledger
  keeps it. A URL frame leaves that estimate at $0 with Apicity's warning.

Evidence is offline: `server/src/media/nunchux.test.ts` runs a Wan, Seedance
and MiniMax video through submit, poll and download, and a Nano Banana edit of
a book image, against a local stub built from apicity's 19 Nunchux recordings,
plus the submit and poll errors those recordings show;
`frontier.test.ts`, the regenerated generation-input goldens and
`docs/generation-models.md` cover the catalog. No provider was called.

## 58. (decision) Apicity 0.29.0 adoption, the exact subject edit and new endpoints — DECIDED 2026-11-20

All 18 `@apicity` packages resolve 0.29.0 from npm (vb-q2mpt). The range moves
from `^0.28.1` to `^0.29.0` in both manifests, because a caret on a 0.x
version pins the minor. 0.29.0 carries two breaking changes.

- **Exact subject edit (apicity PR 744, 752).** KIE gave
  `grok-imagine-image-2-0/image-edit` a new contract (`prompt`,
  `aspect_ratio`, 1-5 `image_urls`) and moved the old body (`prompt`,
  `task_id`, `mask_indexs`) to `grok-imagine-image-2-0/segment-edit`; the old
  body on `image-edit` answers 422 "image_urls is required", so every exact
  edit failed in 0.8.2. `grokImagineImage2EditRequest` now builds a
  `GrokImagineImage2SegmentEditRequestSchema` request and
  `GROK_EXACT_MASK_ADAPTER_ID` is the segment-edit id, which the notebook
  preview maps to KIE. The mask indexes stay the segment-map `index` values,
  counted from 0, unchanged (apicity's recorded segment-edit sent `[0]`, and
  the test builds that exact body). No path sends `task_id` or `mask_indexs`
  to `image-edit`.
  - *A task stored under the old id* resumes. Its stored `taskId` is a KIE
    task like any other and is still polled. The stored request no longer
    parses with the image-edit schema, so `readStoredImageSubjectEditTask`
    reads a stored `image-edit` body with `task_id` and `mask_indexs` as the
    same segment-edit request and keeps the task id. A stored body in the new
    `image-edit` form is not an exact edit and still fails as before. A job
    that failed at submit stored no task id and simply submits a new
    segment-edit.
  - Subject analysis reuses the generation task ID for Grok Image 2.0
    text-to-image outputs. For uploads, segment-edit results and other models'
    outputs, it sends the source image URL to segment-map. An exact edit uses
    the task ID returned by that URL-based map and the matched mask indexes.
    Subjects without a matching segment keep their semantic edit route.
  - *The new `image-edit` is catalogued* as
    `kie:grok-imagine-image-2-0/image-edit`, an edit of 1-5 images by URL with
    a required aspect ratio, priced at $0.02. It is on no frontier board, so it
    needs no gap entry; it is not an exact-edit route.
- **MachGen image settings (apicity PR 734).** Videobook never sends
  `image_config.size_mode` and never reads `height` from a typed generate or
  upscale-quote request: it builds `image_config` from its own size tables
  and reads video heights from its `resolution` option, so no read needs a
  `size_mode` guard. The schema now refuses settings a model does not take.
  The GPT Image 2.6 `quality` values are read from `MACHGEN_IMAGE_SURFACES`
  (low, medium, high, xhigh, max) instead of a second table; `auto` is left
  out because `@apicity/cost` cannot price it. GPT Image 2 keeps high and low
  as `optimization_level` and never sends `image_output.quality`, so xhigh and
  max were never offered to it. The video sweep builds 35,903 accepted
  requests and the image sweep 756, and the 0.29.0 schema accepts every one.
- **New catalog entries**, each with wire and ref tests in
  `server/src/media/apicity-0290.test.ts` and prices from `@apicity/cost`:
  - KIE: Kling 4.0 Image (text-to-image and edits of up to 10 images, mentioned
    as `@image_1` through the `kling4` dialect), GPT Image 2.6 Economy
    text-to-image and edits (PNG only; Videobook drops the GIF fields and always
    sends `aspect_ratio`, which KIE fails without), Grok Imagine Image 2.0 Edit,
    Seedance 2.5 Flash (480p or 720p; text, frames and references), LTX 2.5 Fast
    and Pro text- and image-to-video and LTX 2.5 Fast audio-to-video (operation
    `lip_sync`, output length follows the audio), and Gemini Omni 1.2 Flash
    Extend (`extend_video`; the source's KIE task id as `task_id`). LTX 2.5 Fast
    pins 1080p, because Videobook's preferred 1440p with its 12 s default is a
    request KIE refuses. The Extend request names a source task, not its
    resolution, so `server/src/media/kie-task-source.ts` (formerly
    `seedance-draft.ts`) finds the book video with that task id and passes its
    360p or 720p resolution as `costHints.inputResolution`; an unknown source
    stays $0 with Apicity's warning.
  - fal: MAI Image 2.7 text-to-image, edit and Flash edit (1-5 images). fal
    bills them by tokens, so the estimate is $0 until fal reports the billable
    units, as for fal GPT Image 2.6. A transparent background with JPEG output
    is refused locally; fal documents the rule and does not enforce it.
  - MachGen: Gemini Omni 1.2 Flash (text, first and last frames, references of
    up to 6 images and 3 videos). The grid stores the surface maximums, so
    Videobook refuses an `edit` with more than two images or one video, an
    `extend` with more than one video, and more than 10 s with both frames; its
    Frames mode defaults to 10 s. Seedream 5.5 text-to-image and edits of up to
    10 images, at 1K or 2K sizes inside MachGen's 921,600-4,624,220 pixel range
    (apicity recorded a 1024x1024 edit at $0.028). Hyperflow H3 and Pika H3
    Flex, which the frontier reaches through `MiniMax-H3-Turbo` with
    `adapter: "hyperflow"` or `"pika_h3_flex"`, are the entries
    `machgen:MiniMax-H3-Turbo/hyperflow` and `.../pika_h3_flex`;
    `frontierCatalogId` appends a row's `adapter`.
  - WaveSpeed: SkyReels V4 image-to-video, with its `images` (up to 6 middle
    frames) as the Keyframes slot, and the text-to-video rule that fast mode
    has no sound.
  - Nunchux: GPT Image 2.6 Sunburst and Flare text-to-image and edits of up to
    16 images, with Mask and Markup field slots (not both), PNG, JPEG or WebP,
    and quality low, medium or high (Nunchux offers no xhigh or max). The
    `openai` family is synchronous: the adapter calls
    `v2.openai.images.generations` or `.edits`, sends book images inline as
    `data:image` URIs, refuses an `http:` URL before work, and stores the
    returned `b64_json`. Nunchux bills these by tokens and `extractActual`
    knows no Nunchux billing fields, so the usage ledger prices the finished
    call with `@apicity/cost` from the response's `usage` token counts.
- **Left out.** `kie:kling-4-0/long-image` makes one tall e-commerce detail
  page or web page design, with two skills whose fields exclude each other; it
  is not a picture for a video book and is on no board. MachGen Gemini Omni
  1.2 Flash UPSCALE stays out because `@apicity/cost` leaves it unpriced
  (offered since 0.32.0 prices it; see §62).
  MachGen's new 540p MiniMax H3 and H3 Turbo heights are private like 1080p (a
  403 for accounts without access, and no rate) and join `privateHeights`.
  MachGen and Seedream automatic sizing stays unused, as `@apicity/cost` cannot
  price it. Nunchux's `n` and `moderation: low` are not offered.
- **Existing entries.** KIE Seedance 2.5 adds a 4k tier (H.265 10-bit); its
  catalog default stays 1080p (`pinnedDefaults`), since the preferred-default
  rule would otherwise choose 4k. Apicity's wider schemas reach the existing
  entries unchanged: KIE Grok Imagine image-to-image takes up to 5 images, GPT
  Image 2 edits a background, Seedream 5 Lite an output format and ultra
  quality, Seedance 2.5 `omni_reference_task_type`, and Grok Upscale a
  resolution.
- **Frontier.** The registry holds the 2026-11-19 boards; every row maps to a
  catalog entry or a gap. `googleflow:nano-banana-2` is a new gap (Google Flow
  is not a catalog provider). Ranks moved: MAI Image 2.7 edit is #1 for image
  editing, GPT Image 2.6 Sunburst edits #2, MachGen GPT Image 2 #6 for
  text-to-image, and the WaveSpeed Gemini Omni 1.2 Flash edit is now #2 for
  video editing while SkyReels V4 text-to-video left the board.

Evidence is offline: `apicity-0290.test.ts`, `machgen.test.ts`,
`nunchux.test.ts` (a GPT Image 2.6 generation and edit through the local
stub, priced from reported tokens), `kie-task-source.test.ts`,
`frontier.test.ts`, `server/src/tools/image-subjects.test.ts` (the recorded
segment-edit body at index 0, and resume under the new and old ids), the
regenerated generation-input goldens and `docs/generation-models.md`. No
provider was called.

## 59. Apicity 0.30.0 adoption — RESOLVED (2026-11-22)

Updated all `@apicity/*` packages to `^0.30.0` and added `@apicity/google` and
`@apicity/googleflow` to `server/package.json`:

- **Breaking removal:** `machgen:MiniMax-H3-Omni` was retired upstream in
  `@apicity/machgen@0.30.0` and removed from `server/src/media/machgen.ts`,
  `server/src/media/catalog.ts`, and `server/src/media/machgen.test.ts`.
- **Existing provider additions & upgrades:**
  - fal: `fal:kling/v4/text-to-image`, `fal:kling/v4/image-to-image` (1-10
    images with `@ImageN` mentions via the `seedance` dialect), and
    `fal:bytedance/seedream/v5.5/edit` (with local transparent+JPEG guard).
  - WaveSpeed: `wavespeed:kwaivgi/kling-image-v4.0/text-to-image`,
    `wavespeed:kwaivgi/kling-image-v4.0/edit` (1-10 images with `<<<image_N>>>`
    mentions via the `kling_omni` dialect),
    `wavespeed:openai/gpt-image-2.5-sunburst/edit`, and
    `wavespeed:openai/gpt-image-2.5-flare/edit` (1-16 images plus `Mask`).
  - KIE: Kling 4.0 reference-to-video and keyframe-to-video gain `4k`,
    `dynamic_range` (`sdr`/`hdr`), and `4:3`/`3:4` aspect ratios while pinning
    default `resolution: "1080p"` so preferred-defaults does not jump to `4k`.
  - Alibaba (`DASHSCOPE_API_KEY`): added `alibaba:wan3.0-video`,
    `alibaba:wan3.0-video-prime`, and `alibaba:happyhorse-1.0-video-edit` on
    DashScope International (`dashscope-intl.aliyuncs.com`), with async
    `alibaba_media` task polling in `reconcile-project-work.ts` and
    `alibabaDeploymentScope: "International"` passed to `@apicity/cost`.
- **New catalog providers:**
  - OpenAI (`OPENAI_API_KEY`): `openai:gpt-image-2.6-sunburst`,
    `openai:gpt-image-2.6-flare`, `openai:gpt-image-2.5-sunburst`,
    `openai:gpt-image-2.5-flare`, and hidden `openai:gpt-image-2` (revealed by
    t2i #6), synchronous `v1.images.generations` and multipart `v1.images.edits`
    with inline book images and Mask/Markup field slots.
  - Google Vertex (`@apicity/google`): `google:gemini-nano-banana-2.1`
    (`GOOGLE_API_KEY` + project) via `generateContent`, and
    `google:gemini-omni-1.2-flash` / `google:gemini-omni-1.1-flash-preview`
    (`GOOGLE_SERVICE_ACCOUNT_JSON` RS256 OAuth2 Bearer token + project) via
    Vertex global `interactions`. Per-model credential availability uses
    `providerEnvKey(model)`.
  - Google Flow (`@apicity/googleflow`, `GOOGLE_FLOW_API_KEY`):
    `googleflow:nano-banana-2` (sync `POST /images`),
    `googleflow:omni-flash-1.2` and `googleflow:omni-flash` (async
    `POST /videos` + `GET /jobs/{jobId}` polling via `googleflow_media` tasks),
    uploading book media through `POST /assets`.
- **Fullscreen image editor & frontier:** Wired `openai`, `google`, and
  `googleflow` edit runners into `image-edit-models.ts`,
  `_image-edit-adapter.ts`, and `use-image-edit-models.ts` alongside WaveSpeed
  GPT Image 2.5 edits (40 edit models total), clearing 5 gaps in
  `frontier-gaps.ts`.

Evidence is offline in `server/src/media/apicity-0300.test.ts`,
`machgen.test.ts`, `frontier.test.ts`, `model-family.test.ts`,
`image-edit-models.test.ts`, and `server/src/tools/image-subjects.test.ts` with
local HTTP stubs; no paid provider was called.

## 60. Apicity 0.31.1 model coverage and pricing (2026-11-26)

The nine new endpoints have catalog entries. The November 25 frontier boards
map to those entries and the existing eleven endpoint gaps. Hyperflow H3 ranks
fourth for reference-to-video through the existing MachGen MiniMax-H3-Turbo
adapter at 480p and 768p.

| Model | Request and estimate |
| --- | --- |
| fal Seedance 2.5 Flash | Frame and reference modes offer 480p and 720p. An explicit reference output size can be priced per generated token. In frame mode the input image determines the output dimensions. The SDK cannot derive its token count locally. Section 41 describes the dynamic estimate. |
| WaveSpeed Seedance 2.5 Flash | Frame and reference generation support upscaled 1080p and 4k in MP4. MOV requires 480p or 720p. Reference prompts use `@Image 1`, `@Video 1` and `@Audio 1`. Reference video duration contributes to the quote. |
| MachGen Seedance 2.5 Flash | Text, frame and reference generation use the published 480p and 720p grids. The recorded four-second 480p frame request costs $0.269012. |
| WaveSpeed MAI Image 2.7 and Flash | MAI Image 2.7 generates at 1k or 2k. Both edit endpoints accept one to five images and charge for each source. |
| WaveSpeed SkyReels V4 | Reference mode accepts three images and one video. A video reference selects its own rate. Fast mode requires sound off. |
| MachGen Seedance 2.5 | 2160p costs $0.913680 per output second. With a reference video the rate is $0.563760 per second of combined input and output. |
| fal FLUX 3 Max | Text, frame and keyframe generation cost $0.26/s at 2K and $0.52/s at 4K during the promotion ending December 7. |

The provider schemas also supply the 30-second fal HeyGen Video duration and
the 20,000-character fal Wan 3.0 and Prime prompt limit. Offline checks live
in `server/src/media/apicity-0311.test.ts`, `server/src/media/frontier.test.ts`
and `server/src/tools/estimate-cost.test.ts`.

## 61. Apicity 0.31.2 options, limits and 4K tiers (2026-11-27)

`@apicity/*` 0.31.2 adds no endpoint. It widens options on models Videobook
already lists, adds new resolution tiers with fal's published rates, and
lowers one estimate.

4K is offered and is not the default. fal Seedance 2.5 (text, image and
reference video, standard and US, and both draft completions) and fal Kling 4
(text, image and reference video and video edit) gain 4K. Videobook's
defaults pick the highest video resolution, so each of these entries now
keeps an explicit 1080p default. A default 12-second clip makes the same
request as before and estimates at the same price. When 4K is chosen, a
12-second clip estimates at about $22.08 on Seedance 2.5 (from about $13.70 at
1080p) and $6.59 on Kling 4 (from $2.82).

| Model | What changed |
| --- | --- |
| fal Kling 4 | 4K on all four video endpoints, an HDR switch (off by default; $3.38 at 1080p and $7.52 at 4K for 12 seconds), and 4:3 and 3:4 for text and reference video. HDR at 720p has no published rate, so Videobook refuses it before a run. A video edit is now priced from the source video's length (12 seconds: $3.38 at 1080p, $7.90 at 4K). |
| fal Seedance 2.5 | 4K on standard and US generation and draft completion, with the 1080p default kept. |
| fal FLUX 3 | 1.5K for generation and edits at $0.07 per image. The default stays 2K. |
| KIE Seedream 5.5 | 3K for generation and edits at $0.071 per image, plus $0.0072 per source image for edits. A 3K edit needs a fixed aspect ratio. The default stays 2K. Layer decomposition has no 3K. |
| fal Seedream 5 Lite | Up to 15 images per generation (`max_images`, was 6). The estimate counts `num_images` x `max_images` as an upper bound and says so. |
| fal Seedream 5 Flash | The `auto_1.5K` image size for generation and edits. |
| fal Ideogram 4.5 | The `auto` image size, and `provider_auto` for edits. High-quality generation now estimates at $0.10 per image (was $0.22). High-quality edits stay $0.22. |
| fal Nano Banana Pro | Aspect ratios 4:1, 1:4, 8:1 and 1:8 for generation and edits. |
| fal Grok Imagine Image | The `auto` aspect ratio. |
| fal Grok Imagine Video 1.5 | Aspect ratios 21:9 and 5:2 for text, lite text and reference video. |
| fal Kling 3 Pro | The `intelligent` shot type for image-to-video. |
| fal Wan 2.7 image edit | Prompts up to 2,000 characters (was 500). |

Not offered: the `auto` task of fal Seedance 2.5 reference-to-video (standard,
US and Flash). `@apicity/cost` does not price it and fails closed with a
warning (the model may pick editing or extension, so no cost can be shown
before the run), so Videobook keeps the task list at reference, editing and
extension. Flash listed `auto` since `@apicity/fal` 0.31.1 and was matched to
standard and US in vb-qms5g.

Not listed in Videobook, so nothing changes: fal Wan 2.7 text-to-image and
the Wan 2.7 Pro endpoints, fal Meshy 6 Lite and Meshy 7 / 7.1, fal Grok
Imagine Image 2.0, and fal Seedream 5 Pro.

Offline checks live in `server/src/media/apicity-0312.test.ts` and
`server/src/media/fal-dynamic-cost.test.ts`. No provider was called.

## 62. Apicity 0.32.0 models, Sol Standard rates and frontier boards (2026-12-02)

`@apicity/*` 0.32.0 adds 35 video operations on 34 endpoint paths (WaveSpeed
18, Nunchux 11, fal 5) and three free Nunchux task lookups. Nothing was
removed. Videobook offers 33 of the 35 operations and leaves out the two
WaveSpeed spicy variants.

| Provider | New in Videobook |
| --- | --- |
| WaveSpeed | MAGI-2 text, image and reference video. Kling 4.0 text, image (first, middle and last frames, 10 in all), reference (images, videos and audio, 15 in all), video edit and video extend, with 720p, 1080p and 4K and an HDR switch at 1080p and 4K. Kling 4.0 Flash text, image, reference and video edit (720p, up to 20 s). Wan 3.0 Prime text, image, reference and video edit. |
| Nunchux | Seedance 2.5 Flash text, frames and references (one entry on the v2 Seedance path, up to 10 images, 5 videos and 5 audio). MiniMax H3 Fast: one entry for text and frames, one for references, with the radical speed or radical value tier at a 480p or 768p short edge. Kling 4.0 and Kling 4.0 Flash text, image and Omni (references, or an edit of the first video with any others as references). |
| fal | Seedance 2.5 Flash text-to-video. Kling 4.0 Flash text, image, reference and video-to-video. |
| MachGen | Gemini Omni 1.2 Flash upscale of a book video to 720p, 1080p or 2160p. It was left out in §58 only because it had no price. |

Defaults. Every new entry's default request is at most 1080p (MiniMax H3
Fast at a 768p short edge, Kling 4.0 Flash and Seedance 2.5 Flash at 720p).
Where a new entry has a 4K tier (WaveSpeed Kling 4.0 and the MachGen
upscale), 4K or 2160p can be chosen and shows its own estimate, and 1080p
stays the default. No existing entry's default request changed.

How Nunchux runs them. Seedance 2.5 Flash, Kling 4.0 and Kling 4.0 Flash are
tasks: Videobook polls them with the free lookups
`v2.bytedance.contents.generations.tasks.retrieve`, `v1.klingai.tasks` and
`v2.klingai.tasks`. MiniMax H3 Fast answers in one call: Videobook asks for a
URL and stores the clip. Kling requests carry no model name, so usage is
recorded and priced under the Kling endpoint. Kling inputs get ids
(`first_frame`, `keyframe_1`, `last_frame`, `image_1`, `video_1`) and prompt
mentions are rewritten to them. A Kling 4.0 Omni edit with no duration
follows the base video; a Flash Omni call without one is billed for
Nunchux's 10-second default, so Videobook always sends Flash a duration.

New options on models Videobook already listed:

- WaveSpeed MiniMax H3 video edit: `enable_prompt_expansion`, off unless
  chosen, at the same price.
- WaveSpeed Seedance 2.5 (text, image, reference and edit): `output_format`
  MP4 or MOV, at every resolution and the same price.
- Nunchux Seedance 2.0: 1080p. The default stays 720p. A 5-second 16:9
  clip estimates at $1.89 at 1080p and $0.76 at 720p.

Estimates that moved:

- GPT-5.6 Sol, the intelligence model, uses the Standard rates since
  2026-12-01: $5 / $0.50 / $6.25 / $30 per million input / cached input /
  cache write / output tokens up to 272,000 input tokens, and $10 / $1 /
  $12.50 / $45 above. Recorded Sol usage costs more than under the
  promotion. The research judge's check, measured at about 720 input and 120
  output tokens on 2026-11-27, now costs about $0.0072 (was $0.0053): about
  $8.60 a month at 40 checks a day and $26 at 120.
- MachGen Gemini Omni 1.2 Flash: each reference image adds $0.00168 and each
  reference-video second $0.008688, so a frame or reference request costs a
  little more than before (a 5 s 720p frame clip: $0.3492, was $0.3475).
- WaveSpeed Wan 3.0 keeps its list rates during WaveSpeed's 90 percent
  promotion, so its estimates do not drop.
- Alibaba Token Plan credits are now told apart from pay-as-you-go. Videobook
  prices Alibaba at the International pay-as-you-go rates, so nothing moves.

Left out:

- WaveSpeed Wan 3.0 Spicy and Wan 3.0 Prime Spicy image-to-video. They are
  the unfiltered variants. Videobook keeps spicy generation out of the
  catalog, after the Grok spicy filter in §2. The operator decides whether to
  offer them.
- Nunchux models that 0.32.0 newly prices but Videobook did not list: Wan 3.0
  Prime (a frontier gap until §63 listed it), Wan 2.7 text, image and
  reference video, HappyHorse 1.0 and 1.1 text, image and reference video,
  and Seedance 2.0 Fast and Mini. Follow-up: vb-mj42o.
- Alibaba Wan 2.7 image-to-video now takes 15 seconds, but Videobook lists no
  Alibaba Wan 2.7 image-to-video.

Frontier. The video boards were captured on 2026-11-30. MAGI-2 enters at #1
for image-to-video, #3 for reference video and #7 for text-to-video. Kling
4.0 and its Flash tier rank #6 for image-to-video and #10 for reference video
on fal, KIE, WaveSpeed and Nunchux. MiniMax H3 moved to #7 for
image-to-video, Gemini Omni 1.2 Flash to #6 for reference video and Hyperflow
H3 to #4 for text and #5 for reference video. Nunchux Wan 3.0 Prime was the
only new gap; §63 closes it.

Lockfile. `ws` resolves 8.23.1 (GHSA-37g9-w4hg-h9qr). `@remotion/renderer`
pins `ws` 8.21.0 exactly, so `package.json` overrides it to `^8.23.0`.
`minimatch` resolves 11.0.10 (GHSA-cf2h-pxjq-68xw) through a plain lockfile
update.

Offline checks live in `server/src/media/apicity-0320.test.ts`,
`server/src/media/nunchux.test.ts` (submit, lookup and download through a
local stub for each new Nunchux path), `server/src/media/wavespeed.test.ts`,
`server/src/media/frontier.test.ts`, `server/src/media/input-limits.test.ts`
and the regenerated generation-input goldens. No provider was called.

## 63. Nunchux Wan 3.0 Prime (2026-12-02)

Videobook lists `nunchux:wan3.0-video-prime` (vb-mj42o), so the Nunchux
frontier gap from §62 is gone and `FRONTIER_CATALOG_GAPS` again holds no
Nunchux row. The 2026-11-30 boards rank Wan 3.0 #1 for text-to-video and
reference video, and both rows name Nunchux Prime.

- Scope (mayor ruling on vb-mj42o): Prime alone. It shares the Nunchux Wan
  3.0 entry: text, frames (a first frame and an optional last frame) and
  references (up to 10 images, 5 videos and 5 audio clips of 15 s in all),
  on the same `v1.alibaba.services.aigc.videoGeneration.videoSynthesis`
  submit, polled through `v1.alibaba.tasks` as a `nunchux_media` task.
  Nunchux refuses a `video` item for Wan 3.0 and Prime, so there is no
  Nunchux Prime edit; no board names one.
- Default request: 1080P and 12 seconds in every mode, the same 1080p as the
  WaveSpeed Prime entries. Nunchux has no 4K tier. `@apicity/cost` prices
  Prime at $0.068 / $0.14 / $0.28 per second for 480P / 720P / 1080P, so the
  default estimates at $3.36, and a reference video adds its seconds up to
  15 (a 4 s clip: $4.48).
- Still left out: `wan2.7-t2v`, `wan2.7-i2v`, `wan2.7-r2v`,
  `happyhorse-1.0-t2v`, `happyhorse-1.0-i2v`, `happyhorse-1.0-r2v`,
  `happyhorse-1.1-t2v`, `happyhorse-1.1-i2v`, `happyhorse-1.1-r2v`,
  `dreamina-seedance-2-0-fast-260128` and
  `dreamina-seedance-2-0-mini-260615`. No 2026-11-30 top 10 names them, and
  the operator's rule is the top 10 of each board.

Offline checks: `server/src/media/nunchux.test.ts` (each mode's request,
default and estimate against the `@apicity/cost` row, and a submit, poll and
download through the local stub), `server/src/media/apicity-0320.test.ts`,
`server/src/media/model-family.test.ts`, `server/src/media/frontier.test.ts`
and the regenerated generation-input goldens. No provider was called.

## 64. Apicity 0.32.3 dependency bump (2026-12-06)

Every `@apicity/*` floor is `^0.32.3` (vb-7zq6i). 0.32.1 to 0.32.3 add image
endpoints and refresh the frontier boards; Videobook adopts none of the new
endpoints here. Request payloads for existing entries are unchanged (the
generation-input goldens move only in their option lists).

| What changed | Effect in Videobook |
| --- | --- |
| fal Kling 4.0 Image text-to-image and image-to-image get local rates | Estimates drop the "billed after the call" warning: $0.063 per 2K image, $0.094 at 4K, $0.157 at 8K, plus $0.003 per reference on the edit endpoint. They used to show $0 (or fal's historical average with `FAL_ADMIN_API_KEY`). |
| WaveSpeed Gemini Omni 1.1 Flash 360p rate $0.030 to $0.035 per second | 360p text, image and reference video cost $0.35 instead of $0.30 for 10 s. Defaults (4K) are unchanged. |
| WaveSpeed Seedream 5.5 edit gains a `3k` tier | Selectable at $0.079 plus $0.008 per source; the default stays `2k`, above the 2048 image-resolution ceiling. |
| WaveSpeed GPT Image 2.5 and 2.6 (text-to-image and edit) accept `background` | A new Background control (auto, transparent, opaque). Unset, it is not sent; WaveSpeed returns PNG for transparent, and the stored file takes its type from the result. |
| Frontier boards captured 2026-12-04 | Ranks and Elo move. Nano Banana 2.1 leaves the image-edit board, so the hidden `fal:google/nano-banana-2.1/edit` is hidden again. Grok Imagine Image 2.0, Krea 3 edit and HeyGen Video image-to-video leave their boards. |

The new image endpoints were left out of the bump and adopted afterwards;
see §65.

## 65. Apicity 0.32.1 to 0.32.3 image endpoints (2026-12-07)

The operator ordered "wire up all image and video endpoints" on
2026-12-07 (vb-s6l4a). Every endpoint §64 left out is image generation or
editing, and Videobook now lists 16 of the 17. Each default request stays at
or below 2K, and no existing entry's default request changed (the
generation-input goldens only gained rows).

| Entry | What it does | Default request and estimate |
| --- | --- | --- |
| fal FLUX 3.1 Image and FLUX 3.1 Image (Fast), text-to-image and edit (`fal:blackforestlabs/flux-3.1/...`) | Text or 1-10 images; 1k, 2k or 4k. The optional `bounding_boxes` layout is an API option, not a control. | 2k: $0.06 (Fast $0.04) |
| fal Seedream 5.5 text-to-image | Same options as the Seedream 5.5 edit. | `auto_2K`: $0.0525 |
| fal MAI Image 2.7 Flash text-to-image | Same options as the Flash edit. | 2K; fal bills tokens after the call, so the estimate is $0 with fal's warning, as for the Flash edit. |
| fal Kling 4.0 Long Image (`fal:kling/v4/long-image`) | One tall page. Webpage mode takes the prompt plus optional **Style image** and **Subject image** uploads; Product page mode takes 1-3 product photos and a short, medium or long layout. Connecting photos selects Product page. | Webpage at 2K: $0.596; $0.003 per photo or reference. |
| WaveSpeed GPT Image 2 Edit | 1-16 images; same options as GPT Image 2 text-to-image. Also listed in the image editor's GPT Image 2 family. | 2k, high: $0.41 |
| WaveSpeed Kling 4.0 Long Image | The same two modes; webpage may also take up to 3 reference images, named `<<<image_1>>>` in the prompt. | Webpage at 2k: $0.596 |
| WaveSpeed Seedream 5.5 (`wavespeed:bytedance/seedream-v5.5`) and MAI Image 2.7 Flash text-to-image | Text to image. | 2k: $0.035 and $0.041 |
| Nunchux GPT Image 2.5 Sunburst, 2.5 Flare and GPT Image 2 | Text or up to 16 images plus a mask, like the Nunchux GPT Image 2.6 entries, without markup or complexity (OpenAI rejects both below 2.6). GPT Image 2 stops at medium quality. All three join the image editor's families. | 1152x2048; billed by tokens after the call, so the estimate is $0 with the token-rate note, as for 2.6. |
| Nunchux Seedream 5.5 (`nunchux:dola-seedream-5-5-261028`) | Text or up to 10 images, sent inline from the book; 1K, 1.5K or 2K (describe the shape in the prompt); never watermarked. | 2K: $0.035; $0.008 per edited image. |
| Nunchux Kling 4.0 Image (`nunchux:klingai/image-generation/kling-image-4.0`) | Text or up to 10 reference images named `@image_1`; 2k, 4k or 8k. One image per request (no `n` or series). A `nunchux_media` task polled through `v2.klingai.imageTasks`. | 2k: $0.063; $0.003 per reference. |

Not adopted:

- WaveSpeed Kling Image 4.0 image sets (`kwaivgi/kling-image-v4.0/image-set`).
  Every request returns 2 to 10 images, and a Videobook generation keeps one
  image, so the rest would be paid for and lost. It stays in
  `FRONTIER_CATALOG_GAPS` with that reason until a generation can keep
  several images.

Nunchux, fal and WaveSpeed image endpoints that are on Api City main but not
in 0.32.3 (the WaveSpeed FLUX 3.1 Image routes) come with the next adoption.

Offline checks: `server/src/media/apicity-0323.test.ts` (each default, its
2K ceiling and estimate, the long-image modes and references, the Nunchux
quality caps and the frontier ranks), `server/src/media/nunchux.test.ts`
(Kling Image submit, image-task poll and download, and Seedream inline
edits through the local stub), `server/src/media/wavespeed.test.ts`,
`server/src/media/frontier.test.ts`, `server/src/image-edit-models.test.ts`
and the regenerated goldens. No provider was called.

## 66. Api City 0.32.4 and Kie HappyWan Video / Video Prime (2026-12-09)

Every `@apicity/*` floor is raised to `^0.32.4` in `package.json` and
`server/package.json` (`vb-muqc3`); only the 20 `@apicity/*` packages move in
`package-lock.json`.

Videobook catalogs both new Kie HappyWan video models on
`api.v1.jobs.createTask`: `kie:happywan/video` (**HappyWan**, family
`video:happywan`) and `kie:happywan/video-prime` (**HappyWan Prime**, family
`video:happywan-prime`). Both share Kie's HappyWan input schema and wire all
five modes onto existing Videobook controls:

| Mode | Wire behavior | Limits and defaults |
| --- | --- | --- |
| Text to video (`t2v`) | Text `prompt` (up to 20,000 characters), `reference_task_type: "auto"`. | `1080P`, `9:16`, `duration: 12`, `audio: true`, `output_format: "mp4"`, `return_last_frame: false`, `nsfw_checker: false`. |
| Frames (`i2v`) | `first_frame_url` and/or `last_frame_url` (either alone or both; cannot combine with `reference_*_urls`). Prompt is optional. | Same defaults; frames render as `the first frame` / `the last frame` in prompts. |
| References (`r2v`) | Up to 50 `reference_image_urls`, 10 `reference_video_urls` and 10 `reference_audio_urls` (`reference_task_type: "auto"`, overridable to `"reference"`). Prompt mentions rewrite to `Image1`, `Video1`, `Audio1` in array order (`dialect: "happywan"`). | Video and audio clips: 2–45 s each, 45 s total per modality (`rules.refDurationMs`). |
| Edit video (`v2v`) | Requires `reference_video_urls` (plus optional images/audio); sets `reference_task_type: "edit"`, `aspect_ratio: "adaptive"` and `duration: -1`. | Follows the source video's length; paygate and estimates pass the source length as output and input seconds. |
| Extend video (`extend`) | Requires `reference_video_urls` (plus optional images/audio); sets `reference_task_type: "extend"` and `aspect_ratio: "adaptive"`. | Defaults `duration` to `12` (accepts 2–45 s or `-1`). |

Pricing from `@apicity/cost` 0.32.4 (zero warnings when output and input video
durations are known; fails closed on `duration: -1` with no source video or on
reference videos without known length):

- `kie:happywan/video`: $0.05 / $0.10 / $0.20 per second at `480P` / `720P` /
  `1080P` on output plus input video seconds (default 12 s at `1080P`: $2.40;
  5 s extend of a 10 s clip at `1080P`: $3.00; 8 s edit at `720P`: $1.60).
- `kie:happywan/video-prime`: $0.068 / $0.14 / $0.28 per output second plus
  $0.0408 / $0.084 / $0.168 per input video second at `480P` / `720P` / `1080P`
  (default 12 s at `1080P`: $3.36; 5 s extend of a 10 s clip at `1080P`:
  $3.08; 8 s edit at `1080P`: $3.584).
- Neither HappyWan model appears on the 2026-12-08 frontier boards.

Other Api City 0.32.4 changes in Videobook:

| What changed | Effect in Videobook |
| --- | --- |
| fal FLUX 3 Max 35% promotion ended 2026-12-07 | `fal:blackforestlabs/flux-3-max/{text-to-video,image-to-video,keyframes-to-video}` move back to list rates: $0.17 / $0.29 / $0.40 / $0.80 per second at `720p` / `1080p` / `2K` / `4K` (up from $0.1105 / $0.1885 / $0.26 / $0.52). |
| KIE `gpt-5-6-luna` token rates rise | `@apicity/cost` updates KIE `gpt-5-6-luna` to $0.10 / $0.60 per 1M input / output tokens ($0.01 cached read, $0.125 cache write; up from $0.056 / $0.336). Videobook does not call or estimate `gpt-5-6-luna` (chat uses `gpt-6-astra` and intelligence uses `gpt-5.6-sol` on OpenAI), so Videobook chat estimates are unchanged. |
| Frontier boards refreshed to 2026-12-08 | HeyGen Video 1 returns to `i2v` #10 (`fal:heygen/heygen-video/image-to-video` and `wavespeed:heygen/video-1.0/image-to-video`), replacing SkyReels V4 on `i2v`. Utopai X enters `t2v` #1 (shifting Wan 3.0 to #2, Gemini Omni Flash 1.2 to #7, MAGI-2 to #8, HeyGen Video 1 to #10); Seedance 2.5 moves to `i2v` #1, `v2v` #3 and `r2v` #3 (MAGI-2 to `i2v` #2 and `r2v` #4; Hyperflow H3 to `v2v` #4); GPT Image 2.6 Flare moves to `t2i` #2 (GPT Image 2.5 Sunburst to #3) and FLUX 3.1 Image (Fast) moves to `t2i` #7 (FLUX 3.1 Image Quality to #8). |

Not adopted:

- WaveSpeed FLUX 3.1 Image text-to-image (`wavespeed:api.v3.blackForestLabs.flux3p1Image.textToImage`) and edit (`wavespeed:api.v3.blackForestLabs.flux3p1Image.edit`). Recorded in `FRONTIER_CATALOG_GAPS` for the next adoption.
- WaveSpeed Seedream 5.5 layer decomposition (`wavespeed:api.v3.bytedance.seedreamV5p5.layerDecomposition`). Recorded in `FRONTIER_CATALOG_GAPS` for the next adoption.
- MachGen `MAI-Image-2.7` (`machgen:MAI-Image-2.7`) and `MAI-Image-2.7-Flash` (`machgen:MAI-Image-2.7-Flash`) text-to-image and image-to-image. Recorded in `FRONTIER_CATALOG_GAPS` for the next adoption.

Offline checks: `server/src/media/kie-0324.test.ts` (slots, modes, pinned
defaults, schema cross-field validation, prompt dialect, `modeSendsNoDuration`,
per-resolution pricing with and without input videos for both HappyWan Video
and HappyWan Video Prime, KIE `gpt-5-6-luna` rates, fal FLUX 3 Max list rates,
HeyGen Video 1 `i2v` return and the five not-adopted frontier gaps),
`server/src/media/frontier.test.ts`, `server/src/media/catalog-contract.test.ts`,
`server/src/media/prompt-dialects.test.ts`, `server/src/media/model-family.test.ts`,
`tests/v2/generation-frontier.test.ts`, the updated 0.29–0.32.3 media suites,
and the regenerated generation-input goldens and command docs. No provider was
called.

## 67. Api City 0.32.5: Nano Banana 3, Kie Veo 3.1 Lite and three retired models (2026-12-10)

Every `@apicity/*` floor is raised to `^0.32.5` in `package.json` and
`server/package.json` (`vb-g5319`); only the `@apicity/*` packages move in
`package-lock.json`.

### Nano Banana 3

Nano Banana 3 (family `image:nano-banana-3`, prompt guide `nano_banana`) joins
the catalog for text-to-image and image editing on every provider that already
offers Nano Banana 2.1 through Api City 0.32.5:

| Catalog id | Route | Defaults and limits | Default quote |
| --- | --- | --- | --- |
| `kie:nano-banana-3` | `api.v1.jobs.createTask`, model `nano-banana-3` | `2K`, `9:16`, `background: "auto"`; `1K`-`8K`; `background` `auto`, `transparent` or `opaque`; up to 14 images | $0.03 ($0.02 / $0.045 / $0.09 at `1K` / `4K` / `8K`) |
| `fal:google/nano-banana-3`, `fal:google/nano-banana-3/edit` | `google/nano-banana-3`, `google/nano-banana-3/edit` | `2K`; `1K`-`8K` | none: fal bills tokens, so the quote warns until fal reports the billed units |
| `wavespeed:google/nano-banana-3/text-to-image`, `wavespeed:google/nano-banana-3/edit` | `api.v3.google.nanoBanana3.textToImage`, `.edit` | `2k`, `9:16`; `1k`-`8k`; edit takes 1-14 images | $0.07 text, $0.075 edit |
| `nunchux:gemini-nano-banana-3` | `v2.google.v1beta.interactions` (the `/v2` route alone serves it) | `2K`, `9:16`; `1K`-`4K`; up to 14 images | $0.0504 |
| `google:gemini-nano-banana-3` | Vertex `generateContent`, model `gemini-nano-banana-3` | `2K`, `9:16`, `png`; `1K`-`8K`; up to 14 images | none: Google bills tokens, so the quote warns |

Nano Banana 3 is also in the image editor on all five providers, labelled
**Nano Banana 3 Edit**. The default image model and the default image edit
model then moved from Nano Banana 2.1 to Nano Banana 3 on Kie
(`kie:nano-banana-3`), pinned to `9:16` at `2K` so a default image still quotes
$0.03; `kie:nano-banana-2-1` keeps its own `9:16`, `2K`, `jpg` defaults for
cells and books that already name it. Google's shared image size schema gained
`8K` for Nano Banana 3, so `google:gemini-nano-banana-2.1` now pins its own
`1K`-`4K` list. The Nunchux usage ledger records the
`/v2/google/v1beta/interactions` path.

Nano Banana 3 takes `t2i` #4 and `i2i` #5 on the 2026-12-09 boards, which push
Nano Banana 2.1 off `t2i`: `fal:google/nano-banana-2.1` is hidden again, and
the two fal Nano Banana 3 endpoints are shown because they rank.

### Kie Veo 3.1 Lite and the retired models

`kie:veo3_lite` (**Veo 3.1 Lite (Kie)**) takes the same text and image modes as
the Kie Veo 3 entries, at $0.15 / $0.175 / $0.75 a video at `720p` / `1080p` /
`4k` (default `4k`, 8 s: $0.75).

A catalog entry can now carry `retired: { by, on, replacement }`. A retired
entry keeps its id, request builder and family, so books and jobs that name it
still open and read, but it leaves every offer (pickers, `list_generation_models`
without `include_hidden`, notebook actions), and a new generation, notebook run
or estimate with it is refused before any credential check, upload or provider
call, with this message:

| Id | Message |
| --- | --- |
| `kie:veo3` | Kie retired Veo 3 (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite. |
| `kie:veo3_fast` | Kie retired Veo 3 Fast (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite. |
| `googleflow:omni-flash` | Google retired Gemini Omni 1.1 Flash (Google Flow) on 2026-12-05; Gemini Omni 1.2 Flash (Google Flow) replaces it: use googleflow:omni-flash-1.2. |

Google Flow has run the `omni-flash` id as Omni 1.2 Flash since 2026-12-05, at
the Omni 1.2 price, so the entry is retired instead of retitled. Videobook
never switches a request to the replacement on its own. The rows of the three
ids in `tests/v2/fixtures/generation-input-goldens/` stay, with the refusal in
place of the payload, and `googleflow:omni-flash` stays in the
`video:gemini-omni-1-1-flash` family in `server/src/media/model-family.test.ts`,
because a stored book still shows it there.

### Moved estimates

Default requests (old 0.32.4 quote, new 0.32.5 quote):

| Model | Request | Old | New |
| --- | --- | --- | --- |
| `googleflow:omni-flash` (retired; stored payloads) | 8 s at `720p` | $0.24 | $0.48 |
| `googleflow:omni-flash` (retired; stored payloads) | edit, no slice and no source length | $0.40 | $1.20 (15 s upper bound, with a warning) |
| `googleflow:omni-flash-1.2` | edit, no slice and no source length | $0 (warning) | $1.20 (15 s upper bound, with a warning) |
| `googleflow:omni-flash-1.2` | edit of an 8 s source | $0.48 | $0.48 |
| `kie:gemini-omni-video` | image to video, 10 s at `4k` | $1.05 | $1.10 |
| `kie:gemini-omni-video` | edit of an 8 s source at `4k` | $1.26 | $0.88 |
| `fal:heygen/heygen-video/text-to-video`, `/image-to-video` | 12 s at `1080p` | $0.72 | $0.90 |
| `fal:heygen/heygen-video/reference-to-video` | 12 s at `2k` | $0.72 | $1.14 |
| `wavespeed:alibaba/wan-3.0-prime/{text,image,reference}-to-video` | 12 s at `1080p` | $3.60 | $3.36 |
| `wavespeed:alibaba/wan-3.0-prime/video-edit` | 8 s source at `1080p` | $4.80 | $4.48 |
| `fal:minimax/h3-max/insert-video` | 5 s at `768p` | $0.30 | $0.40 |

Kie now bills a Gemini Omni video edit (`kie:gemini-omni-video` with a
`video_list` clip) by the length of the source video and ignores `duration`.
Videobook passes the probed source length as `durationSeconds` to the quote,
the Kie paygate and the usage row; with no known length the quote fails closed
with a warning. Google Flow Omni edits already pass the source length. Videobook
offers no Google Flow extend (`v1.videos.extend` takes only `omni-flash-1.2`)
and no Google Flow upscale, so those price changes reach no Videobook request.

### Frontier boards

All six boards are captured 2026-12-09. Nano Banana 3 enters `t2i` #4 and
`i2i` #5; Nano Banana 2.1 and Seedream 5.5 leave their boards; Agnes Video 3.0
Preview (no API) enters `t2v` #1, moving every other `t2v` row down one place
and HeyGen Video 1 off `t2v`; Seedance 2.5 Flash enters `r2v` #10 and HeyGen
Video 1 leaves `r2v`; fal MAGI-2 image-to-video joins the `i2v` #2 row; the
Gemini Omni Flash 1.1 `v2v` row no longer names Google Flow. The WaveSpeed
Seedream 5.5 layer decomposition gap is gone with its board row.

Not adopted:

- Nano Banana 3 upsample, segment, layer decomposition, SVG layering, dense
  perception and video-to-image on fal: each returns something other than one
  image from a prompt and references (a mask set, layers, SVG, detections or a
  frame), and Videobook has no cell that keeps that output.
- Kie `nano-banana-3-layer-decomposition`: returns a set of layers, and a
  Videobook generation keeps one image.
- fal Seedream 5.5 Layerize: returns a layer set, as above.
- fal MAGI-2 image-to-video (`fal:sandAi.magi2.imageToVideo`, recorded in
  `FRONTIER_CATALOG_GAPS`): MAGI-2 image-to-video is catalogued on WaveSpeed,
  and adding a second provider for it is left to a later adoption.
- Vertex AI Veo `predictLongRunning` / `fetchPredictOperation`: Videobook
  offers Veo through Kie, fal and MachGen, and a Vertex long-running video
  route needs a new adapter and polling path.
- Google `imageConfig.background` and `imageConfig.task`: no existing control
  on the Google Nano Banana entries maps onto them without a product decision
  (a background control for one provider, and a task selector Videobook does
  not have).
- Nano Banana 3 on Google Flow (`v1.images`) is not in Api City 0.32.5.

Still queued from 0.32.4 and not part of this adoption: WaveSpeed FLUX 3.1
Image text-to-image and edit, and MachGen `MAI-Image-2.7` and
`MAI-Image-2.7-Flash`.

Offline checks: `server/src/media/apicity-0325.test.ts` (Nano Banana 3 requests
against each provider schema, defaults, the Kie `background` option, prices,
image editor rows, Veo 3.1 Lite, the retired Flow payload price, Flow and Kie
Omni edit pricing, the moved default quotes and the 2026-12-09 boards),
`tests/v2/retired-generation-models.test.ts` (offer list, refusal messages and
a stored book that names each retired id reopening),
`server/src/media/generate-media.test.ts` (a Kie Gemini Omni edit of a probed
source video priced in the estimate, paygate hints and usage row; retired ids
refused before work is created), `server/src/media/nunchux.test.ts` (the `/v2`
route end to end), `server/src/media/catalog-contract.test.ts`,
`server/src/media/frontier.test.ts`, the updated 0.29–0.32.4 media suites, and
the regenerated generation-input goldens and command docs. No provider was
called.

## 68. Google Flow removed (2026-12-11)

Videobook no longer offers Google Flow (`googleflow`, the useapi.net wrapper at
`api.useapi.net/v1/google-flow`). `@apicity/googleflow` and
`GOOGLE_FLOW_API_KEY` are gone, with the catalog entries
(`googleflow:nano-banana-2`, `googleflow:omni-flash-1.2`,
`googleflow:omni-flash`), the image editor row, the `googleflow_media` task
polling, usage capture and the status labels. The Flow notes in §59 and §67
describe the code as it was then. Nano Banana 2.1 and Gemini Omni 1.2 Flash
stay available from Google (Vertex) and the other providers.

The frontier `googleflow:omni-flash-1.2` row is recorded in
`FRONTIER_CATALOG_GAPS`: Google Flow is not a catalog provider.

A stored `googleflow:*` cell still opens, and a new generation with one is
refused as an unknown model. A stored `googleflow_media` task is never polled
or linked as Kie, and an image whose stored payload names a `googleflow:*`
model gets no Kie status page. Offline checks:
`tests/v2/retired-generation-models.test.ts`,
`server/src/media/generate-media.test.ts`,
`server/src/tools/poll-pending-provider-tasks.test.ts` and
`server/src/tools/provider-task-status.test.ts`.

## 69. Api City 0.33.0: 13 frontier types, Kie Nano Banana 3 inputs (2026-12-12)

Every `@apicity/*` floor is raised to `^0.33.0` in `package.json` and
`server/package.json` (`vb-h3j89`); only the `@apicity/*` packages move in
`package-lock.json`. `@apicity/alibaba` and `@apicity/google` now depend on
`ws`, which the lock already held at 8.23.1 for `@apicity/openai` and
`@apicity/xai`.

### Frontier types and scores

`@apicity/cost` widens `FrontierType` to 13 boards and makes
`FrontierEntry.elo` and `FrontierRow.elo` optional: only Elo boards set them,
and every row carries `score` with its board's `metric`. Videobook ranks
models on the six image and video boards only. `IMAGE_VIDEO_FRONTIER_TYPES` in
`server/src/media/frontier.ts` names them, and the ranking table, the
`ModelFrontierRanking.type` union, the coverage check in `frontier.test.ts`,
the family check in `model-family.test.ts` and the boards section of
`docs/generation-models.md` (`renderGenerationModels` in
`server/src/command-reference.ts`) read only those. All six score by Elo, so
`ModelFrontierRanking.elo` stays a number and the pickers keep printing
`Elo N`; a row without `elo` is skipped. The seven new boards (`stt`,
`stt-streaming`, `tts`, `tts-clone`, `s2s`, `music-vocal`,
`music-instrumental`) are skipped on purpose: four catalog audio models hold a
`tts` row and fal Eleven Music v2.5 a `music-vocal` row, and none of them gets
a ranking. The client's own list (`frontierTypes` in
`src/videobook/generation-frontier.ts`) already held the same six.

On the skipped `tts` board, Gemini 3.8 Flash TTS on fal
(`audio:google-gemini-3-8-flash-tts`) and on Kie (`audio:gemini-3-8-flash-tts`)
fall into two model families. Image and video board entries keep one family
per leaderboard row; audio families were not checked against a board before.

### Kie Nano Banana 3

`kie:nano-banana-3` gains three request fields from the Kie schema
(`NanoBanana3RequestSchema`):

| Field | Videobook input | Rule |
| --- | --- | --- |
| `video_url` | a video slot, 0-1 (`@video1`) | public YouTube link or MP4/MOV/WebM up to 100 MB / 10 min; combines with images |
| `mask_url` | a Mask field slot, 0-1 | needs 1-13 images, `aspect_ratio: "auto"` and `background: "auto"`, and no video |
| `output_format` | Output format setting | `auto` (default), `png`, `jpeg`, `jpg`, `webp` |

A default request now carries `output_format: "auto"` next to `9:16`, `2K` and
`background: "auto"`; with a video it adds `video_url`. A mask with the pinned
`9:16` default is refused before any call with Api City's message
`Aspect ratio: aspect_ratio must be auto when mask_url is set`; choosing
aspect ratio `auto` makes it valid. The per-image estimate does not move:
$0.02 / $0.03 / $0.045 / $0.09 at `1K` / `2K` / `4K` / `8K`, with no surcharge
for a video, a mask or an output format. The nightly remake keyframe
(`server/src/trending/remake.ts`, two images, `9:16`, `2K`) sends the same
request plus `output_format: "auto"` and still quotes $0.03. The image editor
asks every edit model that offers `png` for PNG (`optionsFor` in
`server/src/jobs/_image-edit-adapter.ts`), so Kie Nano Banana 3 edits now send
`output_format: "png"`.

### WaveSpeed Nano Banana 3 Edit mask: not adopted

The WaveSpeed Nano Banana 3 Edit schema gains `mask_image`, which forbids
`aspect_ratio` in the same request. Videobook always sends an aspect ratio
there (the preferred `9:16`; "Use default" falls back to it), so a mask could
never be sent. `wavespeed:google/nano-banana-3/edit` keeps its 0.32.5 input
(`withoutMaskImage` in `server/src/media/wavespeed.ts`); the request is still
checked against the full WaveSpeed schema.

### Moved estimates

| Model | Request | Old | New |
| --- | --- | --- | --- |
| `fal:minimax/h3-max-turbo/reference-to-video` | 12 s at `1080P` (default) | $1.92 | $0.96 |
| `fal:minimax/h3-max-turbo/reference-to-video` | per second at `480P` / `768P` | $0.05 / $0.08 | $0.025 / $0.04 |
| ElevenLabs `scribe_v2` (every transcription, the remake preflight pass) | one hour | $0.22 | $0.20 |

No other catalog default quote moved (every entry and mode compared with the
0.32.5 `@apicity/cost`). ElevenLabs `scribe_v2_realtime` and forced alignment
also moved; Videobook calls neither.

### Request defaults on fal audio models

fal ElevenLabs Music v2.5, Eleven v4, Eleven v4 Turbo, Gemini 3.8 Flash TTS and
Gemini 3.8 Flash Lite TTS gain `enable_safety_checker` (default `true`), so
their requests now send it.

### Frontier boards

All six boards are captured 2026-12-11. On `t2i`, GPT Image 2.5 Flare rises to
#4 and Nano Banana 3 drops to #5. MAGI-2 (WaveSpeed) takes `i2v` #1, `r2v` #3
and `t2v` #7; Seedance 2.5 drops to `i2v` #2 and `r2v` #5; Gemini Omni 1.2
Flash drops to `t2v` #9 and FLUX 3 Max text-to-video to `t2v` #8; MachGen
Hyperflow H3 rises to `r2v` #4; HeyGen Video 1 rises to `i2v` #9 and returns
at `t2v` #10 and `r2v` #7; MiniMax H3 Max and H3 Max Turbo on fal leave `t2v`
and `r2v`. The other rows keep their rank and move by a few Elo. No hidden flag
changes.
Agnes Video 3.0 Preview now has an endpoint, so it leaves the list of models
with no provider endpoint.

New uncatalogued board rows, recorded in `FRONTIER_CATALOG_GAPS`:
`agnes:agnes-video-3.0-preview`, `fal:sandAi.magi2.textToVideo`,
`fal:sandAi.magi2.referenceToVideo` and `googleflow:nano-banana-3`.

### Not adopted

- The Agnes provider (`@apicity/agnes`, Agnes Video 3.0 Preview text-to-video
  and its free task query).
- fal MAGI-2 text-to-video and reference-to-video (MAGI-2 is catalogued on
  WaveSpeed).
- Kie Nano Banana 3 layer decomposition's new `aspect_ratio`, `num_layers` and
  `layer_prompts` inputs and its estimate (the endpoint is still not in the
  catalog, §67).
- WaveSpeed Nano Banana 3 layer decomposition, text-to-vector and upscale.
- Every new audio endpoint: Kie Suno V6 music and ElevenLabs Eleven v4 /
  v4 Turbo; WaveSpeed Eleven v4 / v4 Turbo, Scribe v3, HeyGen Voice and Mureka
  V9.5 background music; fal Qwen-Audio-3.1-TTS Plus; Alibaba
  `qwen-audio-3.1-tts-plus`, voice enrollment and `fun-asr-realtime`; Google
  `gemini-transcribe-live-1`; xAI `grok-voice-3.0` sessions and the wider STT
  schema; ElevenLabs `scribe_v3` and `eleven_v4_turbo` mapping; fal Mureka and
  audio schema widenings beyond the safety checker above.
- The seven audio and music frontier boards.

Offline checks: `server/src/media/apicity-0330.test.ts` (the six Elo boards and
the skipped audio boards, the rank moves, the new gaps and the unwired
additions, the Kie Nano Banana 3 request shapes, refusals and prices, the
remake keyframe, the WaveSpeed mask left out, the H3 Max Turbo card, the Scribe
rate and the fal safety checker default), the updated 0.18.1-0.32.5 media
suites, `server/src/tools/image-subjects.test.ts` (the PNG edit request and the
edit catalog ranks), `server/src/tools/book-usage.test.ts`,
`server/src/tools/transcribe.test.ts` and `tests/v2/trending-retention.test.ts`
(Scribe at $0.20 an hour), `tests/v2/generation-frontier.test.ts`,
`tests/v2/generation-field-slots.test.ts`, and the regenerated
generation-input goldens and command docs. No provider was called.

## 70. Api City 0.33.1: Astra routes and the 2026-12-12 boards (2026-12-13)

Every `@apicity/*` floor is raised to `^0.33.1` in `package.json` and
`server/package.json` (`vb-89k4k`), and `@apicity/anthropic` joins the server
dependencies; only the `@apicity/*` packages move in `package-lock.json`.

### Astra routes

Astra, the model behind the `chat` tool, is now a route: a provider and a model
(`server/src/chat-models.ts`, `server/src/chat-routing-completion.ts`). Each
route calls its provider package:

| Route | Call | Thinking |
| --- | --- | --- |
| `openai:gpt-6.3-astra`, `openai:gpt-6-astra` | `@apicity/openai` Responses, `json_object` | `reasoning.effort: "medium"` |
| `kie:gpt-6-astra` | `@apicity/kie` `post.codex.v1.responses` | `reasoning.effort: "medium"` |
| `anthropic:claude-opus-5-5`, `anthropic:claude-fable-5-2` | `@apicity/anthropic` `v1.messages` | `thinking: { type: "adaptive" }` |
| `kie:claude-opus-5-5` | `@apicity/kie` `post.anthropic.v1.messages` | `thinking: { type: "adaptive" }` |
| `google:gemini-4-neon` | `@apicity/google` express `generateContent`, `application/json` | `thinkingLevel: "XHIGH"` |
| `kimicoding:k3` | `@apicity/kimicoding` `post.coding.v1.messages` | provider default |

Message routes may wrap their JSON in a code fence, which is stripped before
the decision is parsed. An Anthropic `refusal` stop reason and a Google
`blockReason` or safety finish reason end the request with a refusal, as an
OpenAI refusal already did. Kimi Coding is the only usage-plan route: OpenAI,
Anthropic and Google subscriptions have no API inference in Api City, so their
routes bill per token. Usage rows record each route as `chat`; Anthropic and
Kie chat calls are now billable paths, and Kie chat rows complete on the
response instead of waiting for a task.

Gaps, worked around in 0.33.1, and where Api City 0.33.2 left them
(section 71):

- `@apicity/google` types `thinkingLevel` as `MINIMAL`, `LOW`, `MEDIUM` or
  `HIGH`. Gemini 4 Neon's `XHIGH` is sent through a cast, so the express
  request is not checked against the zod schema for that field. Closed in
  0.33.2 (`ac-e9n98q`): `GoogleThinkingLevel` includes `XHIGH`, and the cast is
  gone.
- The `@apicity/openai` Responses type allows `low`, `medium` and `high`
  efforts only; no OpenAI route asks for `xhigh`. 0.33.2 widens
  `reasoning.effort` (`ac-r1mtqc`); the OpenAI routes still ask for `medium`.
- `@apicity/cost` has no rate for `gpt-6.3-astra`, `claude-fable-5-2` or
  `gemini-4-neon`, so their usage rows record tokens with no price, and
  `estimate_cost` keeps forecasting the chat step with `gpt-6-astra`. Closed in
  0.33.2 (`ac-r1mtqc`, `ac-e9n98q`): all three usage rows carry a price, and
  `estimate_cost` forecasts the chosen route where Api City can.
- Kie serves `claude-opus-5-5` and `gpt-6-astra` (both priced), but Api City
  lists neither `claude-fable-5-2` nor `gpt-6.3-astra` nor `gemini-4-neon` on
  Kie, so those have no Kie route. 0.33.2 adds Kie `gpt-6-3-astra` on
  `codex/v1/responses` (`ac-3dl51i`), now the `kie:gpt-6-3-astra` route, and Kie
  `gemini-4-neon` on two paths that fit no Astra route call (`ac-hdwswi`,
  `ac-p4z5uy`); Kie still has no `claude-fable-5-2`.
- `@apicity/anthropic` exposes no `output_config.effort`; Anthropic routes use
  adaptive thinking alone. 0.33.2 adds `output_config` to `v1.messages`
  (`ac-u0yigu`) and to Kie `post.anthropic.v1.messages` (`ac-y6evl8`).
  Videobook has no effort setting for Astra, so the Anthropic routes still send
  adaptive thinking alone and leave the effort at the API default.

### Frontier boards

All six image and video boards are captured 2026-12-12. Seedance 2.5 drops to
`i2v` #3 and `t2v` #7 and rises to `r2v` #4; Seedance 2.5 Flash drops to `i2v`
#10 and leaves `r2v`; Seedance 2.0 drops to `i2v` #6; Kling 4.0 drops to `i2v`
#7; MiniMax H3 drops to `t2v` #5 and `i2v` #8; MachGen Hyperflow H3 drops to
`t2v` #6 and `r2v` #5; MAGI-2 (WaveSpeed) drops to `i2v` #2 and leaves `t2v`;
HeyGen Video 1 leaves `t2v` and drops to `r2v` #10; MiniMax H3 Max and H3 Max
Turbo on fal return at `t2v` #10 and `r2v` #7. No hidden flag changes. fal
MAGI-2 text-to-video left the boards, so its `FRONTIER_CATALOG_GAPS` entry is
removed. Kung Fu Santa Preview replaces HiDream-O1-Video-1.1 in the list of
models with no provider endpoint.

### Moved estimates

None: every catalog entry and mode quotes the same price as with the 0.33.0
`@apicity/cost`, and so does the `gpt-6-astra` chat forecast.

### Not adopted

- Kie Nano Banana 3 segment and upscale endpoints.
- OpenAI `gpt-live-1.1` and `/live/sessions`.
- xAI streaming speech to text (`connectXaiStt`) and its rate.
- ElevenLabs realtime speech to text.
- Alibaba `qwen-audio-3.1-tts-flash`.
- WaveSpeed HeyGen Voice Turbo, Mureka V9 background music and Mureka V9.5
  song generation (listed in `NOT_OFFERED` in
  `server/src/media/wavespeed.test.ts`).

Offline checks: `server/src/tools/chat-routes.test.ts` (every route's request
against a local stub, credentials, refusals, usage rows and prices, the legacy
id, the catalog and its fallback), `server/src/chat-models.test.ts`,
`server/src/tools/provider-key-status.test.ts` (the Anthropic row and billing),
`tests/v2/astra-settings.test.ts`, `tests/v2/chat-models.test.ts`,
`tests/v2/command-composer-controls.test.ts`, the 0.18.1-0.33.0 media suites
moved to the 2026-12-12 ranks, `tests/v2/generation-frontier.test.ts` and the
regenerated command docs. No provider was called.

## 71. Api City 0.33.2: Astra rates, Kie GPT-6.3 Astra and the 2026-12-13 boards (2026-12-14)

Every `@apicity/*` floor is raised to `^0.33.2` in `package.json` and
`server/package.json` (`vb-2muyf`); only the `@apicity/*` packages move in
`package-lock.json`.

### Astra

- `kie:gpt-6-3-astra` is a new route: `@apicity/kie`
  `post.codex.v1.responses` with model `gpt-6-3-astra` and
  `reasoning.effort: "medium"`, on `KIE_API_KEY`. Kie answers with the dotted
  `gpt-6.3-astra`; the usage row keeps the request id and is priced at Kie's
  2.40 and 12.00 USD per million input and output tokens.
- The usage rows of `openai:gpt-6.3-astra` (8 and 40 USD per million input and
  output tokens), `anthropic:claude-fable-5-2` (8 and 40) and
  `google:gemini-4-neon` (3 and 15 on the Vertex AI express host) now carry a
  price.
- The Gemini 4 Neon request sets `thinkingLevel: "XHIGH"` through the typed
  `GoogleThinkingLevel`.
- `estimate_cost` forecasts a `chat` call on the route its `model` names:
  OpenAI routes through `v1.responses`, Anthropic routes through
  `v1.messages`, and the Kimi Coding plan as free. Api City has no reviewed
  billing record for the Kie chat endpoints and declines a chars/4 forecast for
  Gemini 4 Neon, so the Kie and Google routes keep the `gpt-6-astra` forecast,
  with a note that names the route.

Gaps:

- Kie serves `gemini-4-neon` only on the streamed
  `gemini/v1/models/gemini-4-neon:streamGenerateContent` and on the OpenAI chat
  completions path `gemini-4-neon-openai/v1/chat/completions`. Neither matches
  a route call Videobook makes (Responses or Messages), so there is no Kie
  Gemini 4 Neon route.
- Kie has no `claude-fable-5-2`.
- Both Anthropic paths accept `output_config.effort`, but Videobook has no
  effort setting for Astra, so the Anthropic routes keep adaptive thinking
  alone.

### Frontier boards

All six image and video boards are captured 2026-12-13. Seedance 2.5 rises to
`i2v` #2 and `r2v` #3; MAGI-2 (WaveSpeed) returns to `t2v` #10 and drops to
`i2v` #3 and `r2v` #4; Gemini Omni Flash 1.2 leaves `t2v` and `r2v` and keeps
`v2v` #2; Seedance 2.5 Flash returns to `r2v` #10; Seedance 2.0 rises to `r2v`
#7; Kling 4.0 reference-to-video rises to `r2v` #8; MiniMax H3 Max and H3 Max
Turbo on fal rise to `t2v` #9 and `r2v` #6; HeyGen Video 1 rises to `r2v` #9;
GPT Image 2.5 Flare's Elo moves from 1213 to 1212. No hidden flag changes. fal
MAGI-2 text-to-video is back on `t2v`, so its `FRONTIER_CATALOG_GAPS` entry
returns.

### Moved estimates

- WaveSpeed Nano Banana 3 (`ac-gy7avo`): text-to-image and edit cost 0.04,
  0.06, 0.12 and 0.35 USD at 1k, 2k, 4k and 8k (were 0.05, 0.07, 0.14 and
  0.40); an edit adds 0.002 USD per input image (was 0.005) and search adds
  0.015 USD (was 0.014). The default 2k text-to-image quote moves from 0.07 to
  0.06 USD and a one-image edit from 0.075 to 0.062 USD. The upscale, layer
  and vector rates moved too; Videobook offers none of those endpoints.
- Every other catalog entry and mode quotes the same price as with 0.33.1.
- The `chat` forecast for `openai:gpt-6.3-astra` moves from 0 to its own rate
  (above).

### Not adopted

- Vertex `gemini-4-argon` now bills at its standard 4 and 20 USD per million
  tokens (`ac-5sbh2r`), and Carbon and Hydrogen are priced; Videobook calls
  none of them.
- Google `generateContent` AUDIO usage in `extractActual` (`ac-qpj9qd`): no
  Videobook Google call asks for audio output.
- The new audio endpoints: fal ElevenLabs Music v1 and v2, Google Lyria 3 Pro
  and MiniMax Music 2.5+; WaveSpeed ElevenLabs Music v1 and v2, ElevenLabs
  Scribe v2, Gemini 3.8 Flash TTS, Google Lyria 3 Pro and 3.5 and Mureka V9
  songs (listed in `NOT_OFFERED` in `server/src/media/wavespeed.test.ts`);
  Vertex Gemini 3.8 Flash TTS, `gemini-transcribe-1`, regional
  `generateContent` and the Gemini 3.8 Live API; ElevenLabs `music_v2_5` and Eleven Realtime v1; OpenAI GPT-Live; Alibaba
  `qwen-audio-3.0-realtime-plus`.

Offline checks: `server/src/tools/chat-routes.test.ts` (the Kie GPT-6.3 Astra
request, the new usage prices, and Gemini 4 Neon on the express host),
`server/src/chat-models.test.ts`, `server/src/tools/estimate-cost.test.ts` (the
route forecasts), the media suites moved to the 2026-12-13 ranks and the
WaveSpeed Nano Banana 3 rates, `tests/v2/generation-frontier.test.ts` and the
regenerated `docs/generation-models.md`. No provider was called.

## 72. Api City 0.33.8: Muse Video 2, PixVerse V7, HappyWan, FLUX 3.1 Video, audio models and the 2026-12-17 boards (2026-12-18)

Every `@apicity/*` floor is raised from `^0.33.2` to `^0.33.8` in `package.json`
and `server/package.json` (`vb-75xis`); only the 20 `@apicity/*` packages move
in `package-lock.json`.

### New image and video models

- **Meta Muse Video 2 (`muse2`)**: five fal endpoints
  (`fal:meta/muse-video-2/{text-to-video,image-to-video,reference-to-video,video-to-video,continue-video}`)
  and three WaveSpeed endpoints
  (`wavespeed:meta/muse-video-2/{text-to-video,reference-to-video,video-edit}`),
  grouped under family `Muse Video 2` (`video:muse-video-2`) with `@ImageN` /
  `@VideoN` / `@AudioN` (`seedance`) prompt rewriting.
- **Meta Muse Image**: `fal:meta/muse-image/text-to-image` and
  `fal:meta/muse-image/edit` under family `Muse Image`.
- **PixVerse V7**: `kie:pixverse-v7/*`, `fal:pixverse/v7/*` and
  `wavespeed:pixverse/pixverse-v7/*` (`text-to-video`, `image-to-video`,
  `reference-to-video`), pinned to `1080p` default (not 4K), automatic
  `ref_name` assignment (`image1`, `video1`, `audio1`) in reference requests,
  and the new `pixverse` prompt dialect (`@image1`, `@video1`, `@audio1`).
- **HappyWan & HappyWan Prime**: `alibaba:happywan` and `alibaba:happywan-prime`
  (DashScope International, `extend` mode restricted to `reference_video`),
  fifteen fal endpoints (`fal:alibaba/happy-wan/*`, `prime/*` and `us/prime/*`
  with `variant: "US"`), and fourteen non-spicy WaveSpeed endpoints
  (`wavespeed:alibaba/happywan/*` and `happywan-prime/*`, including
  `motion-control` with `outputLength: "video"` and `talking-avatar` with
  `outputLength: "audio"`). Prime tiers pin `1080p`/`1080P` defaults.
- **FLUX 3.1 Video & Image**: six fal FLUX 3.1 video endpoints
  (`fal:blackforestlabs/flux-3.1/*` and `fast/*`, defaulting to `1080p` and
  `duration: 12` so estimates price cleanly), four WaveSpeed FLUX 3.1 video
  endpoints (`wavespeed:black-forest-labs/flux-3.1-video/*`), and two WaveSpeed
  FLUX 3.1 image endpoints (`wavespeed:black-forest-labs/flux-3.1-image/{text-to-image,edit}`,
  with `mask_image` omitted on edit like Nano Banana 3 Edit because it conflicts
  with `aspect_ratio`). Reference-to-video enforces the combined 8-file cap.
- **fal MAGI-2**: `fal:sand-ai/magi-2/{text-to-video,image-to-video,reference-to-video}`,
  closing the remaining fal MAGI-2 frontier gaps.
- **MachGen**: `machgen:Kling-v4` (`I2V`/`R2V`, pinned `1080p` default),
  `machgen:MiniMax-H3/recast` (source video by MachGen task id or `@input/`
  upload, plus reference image and `edit_config.scope`/`target`), and
  `machgen:MAI-Image-2.7` / `machgen:MAI-Image-2.7-Flash` (up to 5 edit images,
  token-billed on response usage / billing lookup).
- **WaveSpeed video & upscale**: `wavespeed:alibaba/wan-3.0/video-extend`,
  `wavespeed:alibaba/wan-3.0-prime/video-extend`,
  `wavespeed:bytedance/seedance-2.5-flash/{image-to-video-turbo,motion-control}`,
  `wavespeed:minimax/{h3-highspeed,h3-lite}/*`,
  `wavespeed:wavespeed-ai/minimax-h3/{text-to-video,image-to-video,reference-to-video}`
  (`MiniMax H3 Open`), `wavespeed:wavespeed-ai/minimax-h3-singularity/{image-to-video,reference-to-video}`
  (with widened `minimax_picture` `<Picture N>` / `<Video N>` / `<Audio N>`
  mentions), plus `kie:nano-banana-3-upscale` and
  `wavespeed:google/nano-banana-3/upscale`.

### New audio generation models

- **Kie**: `kie:ai-music-api/generate` (Suno V6, standard $0.06 and
  `max_mode: true` $0.12), `kie:elevenlabs/text-to-speech-v4` and
  `kie:elevenlabs/text-to-speech-v4-turbo`.
- **fal**: `fal:elevenlabs/music/v2`, `fal:fal-ai/elevenlabs/music`,
  `fal:fal-ai/minimax-music/v2.5`, `fal:google/lyria-3.5`,
  `fal:fal-ai/lyria3/pro`, `fal:mureka/api/generate/song`,
  `fal:mureka/api/generate/instrumental`, `fal:alibaba/qwen-audio-3.1-tts/plus`,
  `fal:heygen/heygen-voice` and `fal:heygen/heygen-voice/turbo`.
- **WaveSpeed**: all 14 audio generation endpoints
  (`elevenlabs/eleven-v4`, `elevenlabs/eleven-v4-turbo`,
  `google/gemini-3.8-flash/text-to-speech`, `heygen/voice`, `heygen/voice/turbo`,
  `elevenlabs/music`, `elevenlabs/music-v2`, `google/lyria-3-pro/music`,
  `google/lyria-3.5/music`, `mureka-ai/mureka-v9/{generate-bgm,generate-song}`
  and `mureka-ai/mureka-v9.5/{generate-bgm,generate-song,prompt-to-song}`).
- **Alibaba**: `alibaba:qwen-audio-3.1-tts-plus` and
  `alibaba:qwen-audio-3.1-tts-flash` via DashScope International
  `/api/v1/services/audio/tts/SpeechSynthesizer` (billable usage path, URL or
  base64 audio output).
- **Google Vertex**: `google:gemini-3.8-flash-tts` via `generateContent` with
  `responseModalities: ["AUDIO"]`, PCM-to-WAV RIFF wrapping before MP3 storage,
  and audio-token actual cost derivation through `@apicity/cost` `extractActual`.

### Frontier boards

Image `t2i` and all four video boards (`t2v`, `i2v`, `v2v`, `r2v`) are captured
2026-12-17; `i2i` is captured 2026-12-15. Muse Video 2 debuts at #1 on `t2v`,
`v2v` and `r2v` and #3 on `i2v`; HappyWan takes #1 on `i2v`, #2 on `v2v` and
#3 on `t2v`/`r2v`; PixVerse V7 takes #2 on `t2v`/`i2v`/`r2v`; FLUX 3.1 (Quality)
enters `v2v` at #6; Nano Banana 3 rises to #4 on `t2i` ahead of GPT Image 2.5
Flare (#5). All nine previously deferred gaps (fal MAGI-2, MachGen MAI Image
2.7/Flash, WaveSpeed FLUX 3.1 Image, and removed `wan2.7-videoedit` rows) are
closed; the two new WaveSpeed HappyWan spicy variants are recorded in
`FRONTIER_CATALOG_GAPS` as intentionally excluded.

### Moved estimates

- `fal:minimax/h3-max-turbo/reference-to-video` moves to the 2026-12-17 rate
  card: 480P $0.05/s (was $0.025/s), 768P $0.08/s (was $0.04/s), 1080P $0.16/s
  (was $0.08/s), and reference tokens beyond 4,096 at $0.02 per 1,000 (was
  $0.024).

### Not adopted

- Non-catalog providers: `@apicity/agnes` (`agnes:agnes-video-3.0-preview`) and
  `googleflow:*`.
- WaveSpeed spicy video variants (`happywan`, `happywan-prime`, `wan-3.0`,
  `wan-3.0-prime`, `seedance-2.5-flash`).
- Multi-image/layer/vector endpoints (`klingImageV4p0.imageSet`,
  `seedreamV5p5.layerDecomposition`, `nanoBanana3.layerDecomposition`,
  `nanoBanana3.textToVector`, `kie:nano-banana-3-layer-decomposition`,
  `kie:nano-banana-3-segment`).
- Speech-to-text, voice enrollment, and realtime/live WebSocket endpoints
  (`elevenlabs.scribeV2`, withdrawn by WaveSpeed in 0.34.0, §77;
  `elevenlabs.scribeV3`, re-added by WaveSpeed in 0.34.2, §78;
  `alibaba:fun-asr-realtime`,
  `google:gemini-transcribe-live-1`, `xai:grok-voice-3.0`).

Offline checks: `server/src/media/apicity-0338.test.ts` (including local HTTP
stub end-to-end runs for Alibaba and Google TTS), all 34 `server/src/media/*.test.ts`
suites, `tests/v2/generation-frontier.test.ts`, `server/src/tools/image-subjects.test.ts`,
regenerated generation-input goldens and command docs, full `npm run build`,
`npm run build:server`, `npm run typecheck:test`, `npm run test:ci`,
`npm run check:dead-code` and `npm run test:pack-install -- --worktree`. No live
provider was called.

## 73. Api City 0.33.9: MachGen speech, Kie HappyWan Prime 4K, Krea 3 rates and the 2026-12-18 image boards (2026-12-19)

Every `@apicity/*` floor is raised from `^0.33.8` to `^0.33.9` in `package.json`
and `server/package.json` (`vb-c4tzz`); only the 20 `@apicity/*` packages move
in `package-lock.json`. Of those, only `alibaba`, `cost`, `fal`, `google`, `kie`
and `machgen` changed beyond their version.

### New models

- **MachGen speech**: `MACHGEN_AUDIO_MODELS` (`Eleven-v4`, `Fish-S3-Pro`,
  `Fish-Drama-3`) run on `api.v0.generate` as `T2S` and `T2D` tasks.
  `server/src/media/machgen.ts` builds one catalog entry per task from
  `MACHGEN_SPEECH_SURFACES`: `machgen:<model>` (`speech`) and
  `machgen:<model>/dialogue` (`dialogue`), so a surface MachGen adds fails the
  catalog list in `machgen.test.ts` until it is adopted. Each entry offers
  `voice_id` (default MachGen's premade George `JBFqnCBsd6RMkjVDRZzb` for
  Eleven v4 and Sarah `933563129e564b19a115bedd57b7406a` for Fish Audio) and
  exactly the `audio_config` settings the surface lists (`speed` only on Fish
  `T2S`, within `speedRange`). `output_format` is always `mp3_44100_128`, the
  format every surface takes. A dialogue entry speaks either its prompt in
  `voice_id` as one turn or a `turns` list, never both; MachGen ignores the
  `T2D` prompt, so it is sent empty. Apicity's request schema enforces the
  character, voice and turn caps. Tasks poll as `machgen_media`, finish on
  `task_output.audio`, download through `api.v0.assets` (a WAV or Ogg answer is
  converted to MP3 like other audio), and record `audio` usage. Estimates come
  from `@apicity/cost`: Eleven v4 0.00008 USD per character, Fish Audio S3 Pro
  0.000015 and Drama 3 0.00005 USD per UTF-8 byte (dialogue bytes include
  MachGen's `<|speaker:N|>` prefixes). Voice lists
  (`GET /api/v0/audio/voices`) are not wired, so a voice other than the default
  is given by id. Fish Audio Drama 3's `AUDIO_EDIT` task is not wrapped by
  apicity and is not catalogued.

### Changed schemas

- **Kie HappyWan Prime** (`kie:happywan/video-prime`) gains a `4K` resolution,
  `dynamic_range` (`sdr` default, `hdr` at 4K only) and the 4K-only `UHD` and
  `DCI` aspect ratios. Preferred defaults would pick 4K, so the entry pins
  `resolution: "1080P"`; every default request is unchanged except the new
  `dynamic_range: "sdr"` that apicity's schema default adds. `kie:happywan/video`
  is unchanged.
- **fal Krea 3** (`fal:krea/v3/text-to-image`) adds `reasoning_level` `high`.
- **MachGen GPT Image 2.x** accepts a top-level `n` that submits up to 10
  independent tasks and answers `task_ids`. A Videobook generation keeps one
  image, so the catalog never sends `n`.

### Moved estimates

- fal Krea 3 is priced per image by `image_size` tier and `reasoning_level`
  (text-to-image 0.03 / 0.05 USD up to 1K and 0.06 / 0.08 USD above; edits
  0.03 / 0.06 USD plus 0.02 USD per input image), replacing 0.025 USD per
  megapixel. The default
  `image_size` `auto` still prices 0 with a warning, as before.
- WaveSpeed Muse Video 2 (`text-to-video`, `reference-to-video`, `video-edit`)
  moves from 0.09 to 0.08 USD per second. No other catalog default estimate
  moved: every `MODEL_ENTRIES` mode was priced against the 0.33.8 and 0.33.9
  cost packages.

### Frontier boards

The `t2i` and `i2i` boards are captured 2026-12-18; the four video boards stay
at 2026-12-17. GPT Image 2.5 Flare rises to #4 on `t2i` and #5 on `i2i`, and
Nano Banana 3 falls to #5 and #6. The speech and music boards changed too, but
Videobook ranks only the image and video boards. No new catalog gap.

### Not adopted

- Speech-to-text and live endpoints: `alibaba:qwen-audio-3.1-asr-flash-message`
  (inference WebSocket) and `google:gemini-3.5-transcribe-live` (Vertex Live
  WebSocket), as in section 72.

Offline checks: `server/src/media/apicity-0339.test.ts`, MachGen speech and
dialogue task runs against the local MachGen stub in `machgen.test.ts`,
regenerated generation-input goldens and command docs. No live provider was
called.

## 74. Api City 0.33.12: lip-sync models, LongCat Avatar 1.6 and Wan 2.2 speech-to-video (2026-12-20)

Every `@apicity/*` floor is raised from `^0.33.9` to `^0.33.12` in
`package.json` and `server/package.json` (`vb-3r865`); only the 20
`@apicity/*` packages move in `package-lock.json`. Of those, only `cost`, `fal`,
`kie` and `openai` changed beyond their version.

### New lip_sync models

The operator asked for as many lip-sync models as Videobook can call. A sweep of
every request schema in `@apicity/kie`, `@apicity/fal`, `@apicity/wavespeed`,
`@apicity/alibaba`, `@apicity/machgen`, `@apicity/nunchux`, `@apicity/google`,
`@apicity/xai` and `@apicity/endless` for an audio input whose sound the mouth
follows found three more:

- **Kie LongCat Avatar 1.6** (`kie:longcat/avatar-1-6`, new in 0.33.12): one
  image and one voice or song in, a talking or singing video as long as the
  audio (1-180 s) out. Optional prompt (up to 2,000 characters), `resolution`
  `480p` or `720p` (default `720p`), `seed` 0-2147483647 and `nsfw_checker`.
  `outputLength: "audio"`: `@apicity/cost` prices the audio's seconds at 0.06
  USD (720p) or 0.03 USD (480p) and refuses to guess without the duration.
- **Kie Wan 2.2 A14B Turbo speech-to-video**
  (`kie:wan/2-2-a14b-speech-to-video-turbo`, typed and priced for months but
  never catalogued): one image, one audio clip and a required prompt. The
  length is `num_frames` / `frames_per_second` (80 / 16 = 5 s by default;
  40-120 frames in steps of 4, 4-60 fps), not the audio, so the entry has no
  `outputLength` and the cost package prices those seconds at 0.06 / 0.09 /
  0.12 USD for 480p / 580p / 720p. Videobook's preferred defaults pick 720p
  over the schema's 480p, as for every visible entry. Titled "Wan 2.2 Speech
  to Video" because the cost package names it plain "Wan 2.2".
- **fal HeyGen Avatar 4** (`fal:fal-ai/heygen/avatar4/image-to-video`) adds
  `lip_sync` to `image_to_video`: its `audio_url` is "an audio file for the
  avatar to lip-sync to" that overrides the prompt and voice. Its default
  request and its fal-dynamic estimate (0.10 USD per output second) are
  unchanged.

That makes 18 `lip_sync` entries. WaveSpeed's two talking avatars were already
catalogued; `wavespeed.test.ts` pins every WaveSpeed endpoint.

### Left out of lip_sync

- Wan 2.7 image-to-video's driving audio (`fal:fal-ai/wan/v2.7/image-to-video`
  `audio_url`, already catalogued as `image_to_video` with an audio ref; and
  Kie `wan/2-7-image-to-video` `driving_audio_url`, Alibaba `wan2.7-i2v`
  `driving_audio`, not catalogued). Neither apicity nor fal's model page says
  the mouth follows it; fal calls it only "driving audio".
- MiniMax H3 `target_audio_url` (fal `minimax/h3*/image-to-video` and
  `text-to-video`): it replaces the soundtrack after generation. MiniMax's lip
  sync is the catalogued `fal:minimax/h3-max/lip-sync/image-to-video`.
- PixVerse VibeMV (`fal:pixverse/music-video/vibemv`, `reference_to_video`):
  a styled music video for a 10 s to 6 min song; the lips follow the vocals
  only with `lip_sync_switch`, which defaults to off. Set it in `options` to
  try it.
- Text-to-video with an audio track (Kie `wan/2-7-text-to-video`, fal
  `fal-ai/wan/v2.7/text-to-video`) has no still or video whose mouth could
  follow (`fal:creatify/boreal` was removed in `vb-ib35w` after fal withdrew
  the endpoint).
- Reference audio in all-in-one video models (Seedance, HappyWan, Wan 3.0,
  Muse Video 2, Vidu Q4, PixVerse V7, MiniMax H3, FLUX 3.1, Magi 2, Kling 4.0
  voices, Kie `wan/2-7-r2v` `reference_voice`) guides voice or music, not
  lips on a given face.
- As the bead ruled: Kie `wan/2-2-animate-move` and `wan/2-2-animate-replace`
  (driven by a video), `omnihuman-1-5` human identification and subject
  detection (helpers), the HeyGen digital-twin routes (a HeyGen avatar id and
  a script), `veed/clean-audio`, and fal's HeyGen `v2/translate` (it dubs a
  video into a language and takes no audio file).

### Changed schemas

- fal Muse Video 2 prompts may be 32,000 characters (31,964 for
  `image-to-video`), up from 10,000.
- OpenAI GPT-Live 1.2 (`gpt-live-1.2`, live sessions with camera input and
  `speech_eagerness`) is a live endpoint and stays out of the catalog, as in
  section 72; `watch_video` uses it (section 75).

### Moved estimates

None. The `@apicity/cost` diff only adds rates: Kie `longcat/avatar-1-6`,
Kie `muse/video-2-0` (0.03 USD per generated second at 720p) and OpenAI
`gpt-live-1.2`.

### Frontier boards

The I2V board's Muse Video 2 row (#3) gains the Kie endpoint `muse/video-2-0`.
`vb-3r865` recorded it in `FRONTIER_CATALOG_GAPS` until `vb-p8p13` adopted it
as `kie:muse/video-2-0` under family `Muse Video 2` (`video:muse-video-2`) with
`t2v`, `i2v` (`first_frame` mapped to `reference_images[0]` and `@Image1`),
`r2v`, `v2v` (`reference_videos`, up to 5 clips / 30 s total) and `extend`
(`previous_video`, called `"the previous video"`, never `@Video1`), removing
the gap row. The speech-to-speech board adds GPT-Live 1.2; Videobook ranks only
the image and video boards.

Offline checks: `server/src/media/kie-lip-sync.test.ts` (LongCat and Wan 2.2
listings, requests against `LongcatAvatar16RequestSchema` and
`Wan22A14bSpeechToVideoTurboRequestSchema`, refusals and estimates),
`server/src/media/apicity-03312.test.ts` (the lip_sync list, HeyGen Avatar 4,
the Muse gap), queued createTask runs in `generate-media.test.ts`, regenerated
generation-input goldens and command docs. No live provider was called.

## 75. GPT-Live-1.2 as `watch_video` (2026-12-20)

Written against `^0.33.11` and landed on top of section 74's `^0.33.12`
floors, so no `@apicity/*` version moves here. The new `werift` dependency
below is the only `package-lock.json` change.

### Adopted

- **OpenAI GPT-Live-1.2** (`post.v1.live.sessions`, listed in
  `OpenAiLiveModelSchema` since 0.33.10) is the first GPT-Live model that takes
  the caller's camera, as an H.264 video section in the WebRTC offer. Videobook
  uses it to watch a video: the new `watch_video` tool streams a video asset
  with its sound into a session and returns the transcript of the model's
  spoken answer ([architecture.md](architecture.md#watching-a-video-with-gpt-live)).
  The session sets `speech_eagerness: "low"` and no delegation. Video goes in
  only over WebRTC, so the server is the WebRTC caller through `werift` (pure
  TypeScript, MIT), fed by the bundled FFmpeg; the primary WebSocket
  (`ws.v1.live.sessions`) carries audio only and is not used.
  `@apicity/cost` prices the session at 0.05 USD per minute plus 0.02 USD per
  minute of shared video; `recordLiveSessionUsage` in
  `server/src/provider-usage.ts` records the `usage.seconds` of
  `session.closed` with the whole session as video time, because the stream
  keeps sending black frames while the model answers.

### Not adopted

- GPT-Live as a voice engine: voice still runs on `gpt-realtime-2.1` and
  `grok-voice-think-fast-2.0`. GPT-Live hands tool work to a delegation
  backend instead of realtime function calls, so it needs its own session
  class. `include_input_audio` belongs to that Responses delegation and is not
  sent.

Kie Muse Video 2.0, the fal Muse Video 2 prompt limits and the 2026-12-19
speech-to-speech board are covered in section 74.

Checks: `server/src/live-video-review.test.ts` and
`server/src/tools/watch-video.test.ts` run the whole path against a local
`werift` peer that stands in for OpenAI (`server/src/live-session-test-server.ts`).
On 2026-12-20 `watch_video` was also run against the live API five times on
27 s clips (0.07 to 0.11 USD each). It described the shots and, once told the
clip's length, timed the cuts within a second or two. It did not catch lip
sync: a control copy whose vocal ran 2 s late was called in sync on two of its
three singing shots, so the tool's description and its `reading` say it does
not verify lip sync or frame timing.

## 76. Api City 0.33.14: Seedance 2.6 and 2.6 Flash on five providers (2026-12-23)

Every `@apicity/*` floor is raised from `^0.33.12` to `^0.33.14` in
`package.json` and `server/package.json` (`vb-yphgg`); only the `@apicity/*`
packages move in `package-lock.json`. Of those, only `cost`, `fal`, `kie`,
`machgen`, `nunchux` and `wavespeed` changed beyond their version.

### Adopted

All 21 Seedance 2.6 endpoints, in two model families, `Seedance 2.6`
(`video:seedance-2-6`) and `Seedance 2.6 Flash` (`video:seedance-2-6-flash`):

| Provider | Models | Operations |
| --- | --- | --- |
| Kie | `kie:bytedance/seedance-2-6`, `kie:bytedance/seedance-2-6-flash` | text, frames, references, edit, extend (one entry each, modes `t2v`, `i2v`, `r2v`, `v2v`, `extend`) |
| fal | `fal:bytedance/seedance-2.6/{text,image,reference}-to-video` and the same three under `seedance-2.6/flash/` | text, frames, references; reference-to-video also edits (`v2v`) and extends (`extend`) |
| WaveSpeed | `wavespeed:bytedance/seedance-2.6/{text-to-video,image-to-video,reference-to-video,video-edit,video-extend}` and the same five under `seedance-2.6-flash/` | one operation each |
| Nunchux | `nunchux:dreamina-seedance-2-6-261215`, `nunchux:dreamina-seedance-2-6-flash-261215` (v2 tasks only) | text, frames, references |
| MachGen | `machgen:Seedance-2.6` | text, frames, references; `reference_video_operation` `edit` or `extend` on references |

Every limit comes from the 0.33.14 schemas. Against Seedance 2.5:

- No 480p and no draft on any provider. Seedance 2.6 runs at 720p, 1080p and
  4k (MachGen `2160p`), Flash at 720p and 1080p. Every entry starts at 1080p.
  No default model changes: Kie Gemini Omni 1.2 Flash is still the default video
  model, and Seedance without a version in chat still means 2.5.
- 4 to 30 s. Up to 30 images, 10 videos and 10 audio clips on Seedance 2.6 and
  10, 5 and 5 on Flash. MachGen's Seedance 2.5 stops at 9, 3 and 3.
- **Kie**: prompts hold 20,480 characters (30,000 on 2.5). Frame requests take
  any aspect ratio, so frames start on `adaptive` and can be changed; 2.5 takes
  only `adaptive`. Flash also has Edit video and Extend video.
- **WaveSpeed**: Flash has edit and extend, and MOV works at every resolution
  (2.5 Flash refuses it above 720p). Reference-to-video names its inputs
  `@Image 1`; the other routes use `@Image1`.
- **Nunchux**: 4k on Seedance 2.6. The v1 task route refuses both ids, so they
  run on v2 like 2.5 Flash.
- **MachGen**: an edit or extend needs `aspect_ratio` `adaptive`. MachGen
  returns 400 otherwise, the schema does not check it, and Videobook refuses it
  before the request.

### Options a mode fixes

`ModeSpec.fixed` (`server/src/media/types.ts`) holds options a mode always
sends. They win over the caller's options, where a mode's `defaults` only fill
gaps. Kie Edit video fixes `adaptive` and `duration: -1`, Kie Extend video fixes
`adaptive`, and both fix `omni_reference_task_type`; fal's edit and extend modes
fix `task` and the `auto` values fal coerces anyway. A saved cell sends every
control it shows, so a mode with plain defaults would have been sent the cell's
9:16. The pickers hide the fixed controls and keep the saved values for other
modes. This replaces the Seedance 2.5 edit special case in `request.ts` and the
client; its requests are unchanged.

### Estimates without a price

These return 0 USD with a warning that says why:

- fal image-to-video: the output follows the input image.
- fal edit and extend: `@apicity/cost` does not price `task` `editing` or
  `extension`, because fal sets the output size itself.
- Nunchux frames when the size of the first frame is unknown. Videobook reads
  it for a book image, so this only affects a URL.

fal's unpriced `auto` task is not offered, as on 2.5.

### Not adopted

- Seedance 2.6 draft, motion-control and talking-avatar routes: 0.33.14 has no
  schema for them, and `vb-yphgg` leaves them out.
- A separate prompt guide. The Kie, fal and WaveSpeed pages for 2.6 give no
  rule that contradicts the Seedance 2.5 guide, so 2.6 uses it.
- fal's reference clip limits (1.8 to 30.2 s, up to 120 s for the one source of
  an extension) are left to fal, as on 2.5.

### Changed schemas

- MachGen's `src_audio_urls` no longer carries a cap of its own; the check
  moved into a refinement. Videobook now declares the cap per model: 3 clips,
  or 10 on Seedance 2.6.
- `NunchuxBytedanceV2GenerationTasksRequestSchema` has a cross-field rule, so
  `.pick`, `.omit` and `.partial` on it throw. Videobook reads its `.shape`
  only.

### Moved estimates

None. Every other catalog entry keeps its default request and price.

### Frontier boards

The image-editing board is captured 2026-12-20: GPT Image 2.5 Sunburst rises to
#3 and GPT Image 2.6 Flare drops to #4. The other image and video boards are
unchanged. No board ranks Seedance 2.6 yet, so both families are in the unranked
group of the pickers.

Offline checks: `server/src/media/apicity-03314.test.ts` (ids, operations,
limits, requests against the provider schemas, estimates),
`tests/v2/generation-fixed-mode-options.test.ts` (review sheet, action sheet and
canvas), `server/src/chat-router.test.ts` (a named Seedance 2.6 in chat),
regenerated generation-input goldens and command docs. No live provider was
called.

## 77. Api City 0.34.0: removals, narrowed limits and the 2026-12-23 boards (2026-12-24)

Every `@apicity/*` floor is raised from `^0.33.14` to `^0.34.0` in
`package.json` and `server/package.json` (`vb-symch`). In `package-lock.json`
only the `@apicity/*` packages move; `@apicity/fal` gains a dependency on `ws`,
which was already in the tree. No default model and no default request changes.

### Removed endpoints

- **fal**: `creatify/boreal`, GPT Image 1.5 and its edit route, Kandinsky 6.0
  Lite and VSR, MAI-Image-2.5 Pro and its edit route, the five H3 Max styles,
  Cosmos 3 Super text-to-image and FLUX 3 Action so101. The catalog had no row
  left for any of them.
- **Kie Veo 3.1 Fast and Quality**: the package schema, prices, slugs and
  display names no longer know `veo3` and `veo3_fast`. Both stay as retired
  rows with their own titles, so an old cell opens and points to
  `kie:veo3_lite`. They are refused before a request is built or priced. Usage
  rows recorded earlier keep their stored cost; the usage panel shows no rate
  for them.
- **WaveSpeed Scribe v2 and v3**: Videobook never called them. It transcribes
  with ElevenLabs `scribe_v2`.

### Narrowed limits

- **WaveSpeed Eleven v4 and Eleven v4 Turbo** took 5,000 characters in `0.34.0`
  (down from 10,000 before, then restored to 10,000 in `0.34.4`; see section 79),
  counted as Unicode code points. Longer text is refused before the request,
  with the limit in the message.
- **MachGen** takes at most 3 source videos on an image task. Videobook's
  MachGen image models take images only and never send a source video.

### Options left out

- **fal Mureka song and instrumental `num_outputs`** (1 to 3, each billed). Only
  1 is accepted, as for every output count: see
  [One output per generation](model-notes.md#one-output-per-generation).
- **fal Nano Banana 3 edit `image_size`** is withheld (`FAL_WITHHELD_OPTIONS` in
  `server/src/media/wire.ts`). The composer has no control for a pixel size on
  this family; it sets the size with resolution and aspect ratio.

### Moved estimates

- WaveSpeed Eleven v4 rises from 0.08 to 0.12 USD per 1,000 characters, and
  Eleven v4 Turbo from 0.04 to 0.06 USD.

### Frontier boards

All image and video boards are captured 2026-12-23, except video editing
(2026-12-17):

- Kling 4.5 Preview is new at #1 for text, frames and references. Muse Video 2
  moves to #2 for text and references, PixVerse V7 to #3, and HappyWan to #4 for
  text, frames and references.
- Kling 4.0 leaves the frame and reference boards, Kling Image 4.0 leaves the
  text-to-image board and FLUX 3 Max leaves the text-to-video board. They stay in
  the pickers' other group.
- GPT Image 2.6 Flare and GPT Image 2.5 Sunburst swap #3 and #4 for image
  editing. Muse Image 2 is new at #9 for text-to-image.

No hidden model becomes visible and no visible model becomes hidden.

Offline checks: `server/src/media/apicity-0340.test.ts` (removals, retired rows,
limits, withheld options, boards), unchanged generation-input goldens and
regenerated command docs. No live provider was called.

### Models added

All three are new rows; no default, preset or recommended model changes.

- **MachGen `Kling-v4.5-preview`** (`machgen:Kling-v4.5-preview`): text to video,
  and image to video from a first frame, a last frame alone, or both. 480p or
  1080p (default 1080p), 3 to 45 seconds, or `-1` for a length the model
  chooses. Text takes seven aspect ratios; frames follow the image, so no ratio
  is sent. Sound is always on and there is no switch for it. A text prompt has at
  most 52,000 ASCII or 22,000 other characters, shared in proportion. MachGen
  marks every 480p clip as a draft. 0.049 USD per second at 480p, 0.197 at 1080p.
  With `-1` the estimate is unavailable and says that MachGen bills the generated
  length.
- **fal `kling/v4.5-preview/reference-to-video`**: 1 to 9 reference images, named
  `@Image1` to `@Image9` in the prompt, 3 to 45 seconds, 480p or 1080p (default
  1080p). 0.066 USD per second at 480p, 0.246 at 1080p. fal also takes a `null`
  duration that reads the length from the prompt; the composer always sends
  seconds, so every request has a price. The package has no route that turns a
  480p draft into a 1080p clip.
- **MachGen `Muse-Image-2.0`** (`machgen:Muse-Image-2.0`): text to image, and
  edits of up to 10 images. Ten aspect ratios with one fixed 1K and one fixed 2K
  size each, read from the package's size table (`MACHGEN_IMAGE_SURFACES`). One
  output, 0.005 USD per image at either size.

### Not built

- **fal `microsoft/mai-transcribe-2`** and its streaming WebSocket. The batch
  route could become a second provider behind `server/src/jobs/_transcribe.ts`,
  which calls ElevenLabs `scribe_v2` only; there is no setting to choose one. The
  stream has no place: voice chat transcribes inside its OpenAI Realtime session.
- **ElevenLabs `infer_speaker_names` and `use_speaker_library`**. `transcribe`
  already asks for diarization and `read_transcript` returns speaker ids, so
  names have a place there once transcripts store them.
- **ElevenLabs `multichannel_output_style`**. No place: Videobook never sends
  `use_multi_channel`.
- **ElevenLabs `transcript_edit`**. No place: word corrections are separate,
  revertible edits on the transcript, and this field bills extra for a second,
  rewritten text.
- **Google Lyria 3 Pro on Vertex Interactions**. The Google adapter already calls
  that route for Gemini Omni video, but reads only video from the answer, so
  music needs an audio reader and a catalog row. The picker has Lyria 3 Pro
  through fal.

## 78. Api City 0.34.2: rate moves, 2026-12-24/25 boards and Scribe v3 return (2026-12-25)

Every `@apicity/*` floor is raised from `^0.34.0` to `^0.34.2` in
`package.json` and `server/package.json` (`vb-req4m`), taking in both `0.34.1`
and `0.34.2`. No default model and no default request changes.

### Inventory and behavior checks

- **WaveSpeed `elevenlabs/scribe-v3`** (`api.v3.elevenlabs.scribeV3`) returned
  in `0.34.2` (`scribe-v2` stays removed). Videobook transcribes with
  ElevenLabs `scribe_v2` directly (`server/src/jobs/_transcribe.ts`), so
  `api.v3.elevenlabs.scribeV3` is listed again in `NOT_OFFERED` in
  `server/src/media/wavespeed.test.ts` as speech-to-text, not audio generation.
- **WaveSpeed `elevenlabs/eleven-v4` and `eleven-v4-turbo`** kept the 5,000
  code-point text limit in `0.34.2` (restored to 10,000 in `0.34.4`; see
  section 79).
- **Flow2API `UNKNOWN_MODEL_KEY`**: Videobook does not match or pin that error
  code anywhere under `server/src/`, `src/`, `tests/` or `docs/`; checked and
  nothing to change.

### Moved rates (`@apicity/cost`)

- **fal `pixelcut/looping-video`**: halved to 0.04 (480p), 0.08 (768p) and 0.16
  (1080p) USD per second (from 0.08, 0.16 and 0.32).
- **KIE Seedance 2.6 Flash**: updated to 0.11 / 0.066 USD per second at 720p
  (without / with video reference) and 0.226 / 0.136 at 1080p (from 0.1375 /
  0.0825 and 0.2825 / 0.17). A 12 second 1080p text clip now estimates at 2.71
  USD (`docs/model-notes.md`).
- **KIE Seedance V1 Pro and V1 Pro Fast** (`bytedance/v1-pro-text-to-video`,
  `bytedance/v1-pro-image-to-video`, `bytedance/v1-pro-fast-image-to-video`):
  updated in `@apicity/cost` to KIE's live feed (not catalogued in Videobook;
  usage rate displays read `@apicity/cost` dynamically via
  `server/src/apicity-rates.ts`).

### Frontier boards

- Image and video boards (`t2i`, `t2v`, `i2v`, `v2v`, `r2v`) move to
  `2026-12-24`; `i2i` stays `2026-12-23`. Dreamina Seedance 2.6 enters `t2v`
  (#3), `i2v` (#2), `v2v` (#3) and `r2v` (#3), shifting lower entries down one
  slot; Muse Image 2 moves to #8 on `t2i` and GPT Image 2 to Elo 1200. Because
  Dreamina Seedance 2.5 leaves `t2v`, the hidden `fal:bytedance/seedance-2.5/us/text-to-video`
  route returns to `hidden` in `docs/generation-models.md` while its `i2v` and
  `r2v` siblings remain visible.
- Speech boards (`stt`, `tts`, `tts-clone`) move to `2026-12-25`: Seed ASR 2.5
  enters `stt` at #1 with no provider and Gemini Transcribe 1 leaves; on `tts`,
  Eleven v4 Turbo moves to #4 and Gemini 3.8 Flash TTS leaves the top 10.

### Models added

All four are new rows; no default, preset or recommended model changes.

- **fal `kling/v4.5-preview/text-to-video`**: text to video, 3 to 45 seconds
  (default 12 s), 480p or 1080p (default 1080p), seven aspect ratios (`auto`,
  `16:9`, `9:16`, `1:1`, `4:3`, `3:4`, `21:9`; default `9:16`), up to 52,000
  characters, ranked #1 on `t2v`. 0.066 USD per second at 480p, 0.246 at 1080p.
- **fal `kling/v4.5-preview/image-to-video`**: image to video from a first
  frame (`start_image_url`), a last frame alone (`end_image_url`), or both;
  output aspect ratio follows the frame so no ratio option is sent. Prompt is
  optional with a start frame alone and required when `end_image_url` is set;
  frame mentions rewrite to `@image_1` and `@image_2`. 3 to 45 seconds, 480p or
  1080p (default 1080p), ranked #1 on `i2v`. 0.066 USD per second at 480p, 0.246
  at 1080p.
- **WaveSpeed `meta/muse-image-2/text-to-image`**: text to image across 11
  aspect ratios (default `9:16`), `1k` or `2k` (default `2k`), `jpeg`, `png` or
  `webp`, ranked #8 on `t2i`, in the `Muse Image 2` family alongside
  `machgen:Muse-Image-2.0`. 0.01 USD per image at either size.
- **WaveSpeed `google/lyria-4/music`**: music generation (songs with lyrics or
  instrumental) with a 1 to 20,000 character prompt, an optional instrumental
  reference audio clip (at least 3 seconds), and `mp3` or `wav` output. 0.125
  USD per generation regardless of format or reference audio.

Offline checks: `server/src/media/apicity-0342.test.ts`, updated
generation-input goldens, regenerated command docs and the media, frontier,
usage and provider-picker suites. No live provider was called.

## 79. Api City 0.34.4: restored Eleven v4 limit, Mureka duration, HappyWan Prime HDR, board updates and four KIE video models (2026-12-28)

Every `@apicity/*` floor is raised from `^0.34.2` to `^0.34.4` in
`package.json` and `server/package.json` (`vb-l2yx5`), taking in both `0.34.3`
and `0.34.4`. `@apicity/bach` is not added. No default model changes.

### Changes under existing catalog models

- **WaveSpeed `elevenlabs/eleven-v4` and `eleven-v4-turbo`**: the text limit
  returns from 5,000 back to 10,000 Unicode code points (0.12 and 0.06 USD per
  1,000 characters unchanged). Tests in `apicity-0340.test.ts`,
  `apicity-0342.test.ts` and `apicity-0344.test.ts` verify 10,000 passes and
  10,001 is refused.
- **fal `mureka/api/generate/instrumental`**: offers the new optional integer
  `duration` option (120 to 300 seconds, matching `fal:mureka/api/generate/song`),
  automatically derived from `@apicity/fal/zod`; combining `duration` with
  `instrumental_id` is refused before submission.
- **WaveSpeed HappyWan Prime** (`text-to-video`, `image-to-video` and
  `reference-to-video`): offer the new optional `dynamic_range` option (`"sdr"`
  or `"hdr"`). Default requests stay at `1080p` and omit `dynamic_range` (billed
  as SDR at 0.28 USD/s); `"hdr"` requires `resolution: "4k"` (refused below 4K)
  and bills 0.59 USD/s (vs 0.51 USD/s for 4K SDR). The other four WaveSpeed
  HappyWan Prime routes (`video-edit`, `video-extend`, `motion-control`,
  `talking-avatar`) do not have `dynamic_range`. Confirmed no `.pick`, `.omit`
  or `.partial` call exists against `WaveSpeedAlibabaHappywanPrimeTextToVideoRequestSchema`
  anywhere in the repository.

### Frontier boards

- `tts-clone` moves to `2026-12-26`; all other boards keep their dates.
- `kie:muse/video-2-0` is now mapped on `t2v` (#2) and `r2v` (#2) in addition
  to `i2v` (#4) at 0.03 USD/s.
- New non-catalog frontier rows recorded in `FRONTIER_CATALOG_GAPS`
  (`server/src/media/frontier-gaps.ts`):
  - `bach:Bach-1.0-Pro` (`api.vdr.video.v2`, `i2v` #8): Bach is a new Api City
    0.34.4 provider and not a catalog provider; the operator decides about
    adopting it.
  - `alibaba:happywan-prime-us` (`t2v` #5, `i2v` #5, `v2v` #2, `r2v` #5): runs
    only in US (Virginia) and needs a US workspace API key and base URL;
    International HappyWan Prime stays catalogued as `alibaba:happywan-prime`.

### Models added

All four run on KIE `api.v1.jobs.createTask`; no default, preset or recommended
model changes.

- **KIE `kling-4.5-preview/text-to-video`**: text to video in the `Kling 4.5
  Preview` family, 3 to 45 seconds, `480p` (0.059 USD/s) or `1080p` (0.221
  USD/s), seven aspect ratios (`auto`, `16:9`, `9:16`, `1:1`, `21:9`, `4:3`,
  `3:4`; default `9:16`), optional `draft` boolean (480p only; refused with
  `1080p`), prompt limit 52,000 ASCII or 20,000 non-ASCII characters shared in
  proportion, ranked #1 on `t2v`. Pins defaults `resolution: "1080p"` and
  `duration: 12` (`pinnedDefaults: ["resolution", "duration"]`) so calls with no
  options always send both and never trigger KIE's unpinned 30 s / 1080p
  fallback (6.63 USD).
- **KIE `kling-4.5-preview/image-to-video`**: frames to video in the `Kling 4.5
  Preview` family, required `first_frame_url` and optional `last_frame_url`,
  optional prompt (same proportional limit), no `aspect_ratio` option, 3 to 45
  seconds, `480p` (0.059 USD/s) or `1080p` (0.221 USD/s), optional `draft`
  (480p only), ranked #1 on `i2v`, with the same pinned `resolution: "1080p"`
  and `duration: 12` defaults.
- **KIE `kling-4.5-preview/reference-to-video`**: reference to video in the
  `Kling 4.5 Preview` family, 1 to 9 `image_urls` referenced as `@image_1` to
  `@image_9` (`dialect: "kling4"`), required prompt (1 to 20,000 characters),
  six fixed aspect ratios (`16:9`, `9:16`, `1:1`, `21:9`, `4:3`, `3:4`; no
  `auto`; default `9:16`), 3 to 45 seconds, `480p` (0.059 USD/s) or `1080p`
  (0.221 USD/s), optional `draft` (480p only; requires every image mentioned in
  the prompt), ranked #1 on `r2v`, with the same pinned `resolution: "1080p"`
  and `duration: 12` defaults.
- **KIE `magi-2/image-to-video`**: frames to video in the `MAGI-2` family,
  required `first_frame_url` and optional `last_frame_url`, required prompt (1
  to 15,000 characters), 4 to 30 seconds (default 12 s), `1080p` only at 0.088
  USD/s, `generate_audio` (default `true`), optional `seed`, no `aspect_ratio`
  option, ranked #7 on `i2v`.

Offline checks: `server/src/media/apicity-0344.test.ts`, updated
generation-input goldens, regenerated command docs and the full CI test suite.
No live provider was called.

## 80. Api City 0.34.6: seven new catalog models, Suno v6.1, MachGen Kling 4.5 pricing and 2026-12-28 boards (2026-12-29)

Every `@apicity/*` floor is raised from `^0.34.4` to `^0.34.6` in
`package.json` and `server/package.json` (`vb-84ohr`), taking in both `0.34.5`
and `0.34.6`. `@apicity/bach` is not added. No default model changes.

### Changes under existing catalog models

- **MachGen `Kling-v4.5-preview`**: rates rise from 0.049 / 0.197 USD/s to
  0.066 USD/s at 480p and 0.246 USD/s at 1080p, before the 15% Generation
  Credit of its rows (Section 77 remains untouched as the dated 0.34.0 record).
  Updated assertions in `apicity-0340.test.ts` and added explicit assertions in
  `apicity-0346.test.ts`.
- **KIE `ai-music-api/generate` (Suno V6)**: `model` now includes `V6_1` and
  `V6_1_WILD` alongside `V6`, `V6_MINI` and `V6_WILD`. The default stays `V6`,
  and pricing stays 0.06 USD per request (0.12 USD with `max_mode: true`).
- **Path escaping and traversal guards**: `@apicity/fal`, `@apicity/xai` and
  `@apicity/free-media-upload` escape IDs and filenames themselves and refuse
  `.` / `..` segments; confirmed no `encodeURIComponent` in `server/src/` feeds
  an Api City call, including all newly added and touched call sites.
- **AbortSignal cleanup and stream teardown**: finished, failed or aborted calls
  release caller `AbortSignal` listeners and close abandoned streams; HAR
  capture and job cancellation tests stay green without loosened assertions.
- **API key validation**: keys containing line breaks are refused before any
  request is sent, and errors name only the header without quoting the key.
- **Unused Api City changes**: no action needed for the fal payload-erase route,
  the xAI `imageToVideo` helper, the xAI realtime fix (`connectXaiRealtime`
  was unchanged), S3, Telegram or Bach.

### Frontier boards

- `i2i`, `tts`, `music-vocal` and `music-instrumental` move to `2026-12-28`;
  other boards keep their dates. On `i2i`, ranks are unchanged with 1-point Elo
  shifts on six rows. On `music-vocal`, `fal:elevenlabs/music/v2.5` leaves the
  top ten while `fal:mureka/v9.6/generate/song` enters at #1 and
  `wavespeed:ace-music/ace-music-v1` enters at #2; on `music-instrumental`,
  `fal:mureka/v9.6/generate/instrumental` enters at #3.
- Two image and video rows add KIE endpoints: `kie:muse/image-2-0` on `t2i`
  (#8) and `kie:magi-2/reference-to-video` on `r2v` (#10).
- `bach:Bach-1.0-Pro` stays in `FRONTIER_CATALOG_GAPS` (`server/src/media/frontier-gaps.ts`).

### Models added

No default, preset or recommended model changes.

- **KIE `muse/image-2-0`**: text to image and image editing/combining in the
  `Muse Image 2` family, accepting up to 10 images named `@Image1` to
  `@Image10` (`dialect: "muse_kie"`), 1–32,000 character prompt, 13 aspect
  ratios (default `9:16`), `1K` or `2K` resolution (default `2K`), optional
  exact pixel `image_size`, and `webp` (default), `png` or `jpeg` output, one
  image per call at 0.005 USD, ranked #8 on `t2i`.
- **KIE `magi-2/reference-to-video`**: reference to video in the `MAGI-2`
  family (`modes: [{ id: "r2v", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }]`),
  up to 10 images, 5 videos (2–30 s each, 30 s total) and 5 audio clips (2–30 s
  each, 30 s total), at least one reference required, 1–15,000 character prompt
  (`dialect: "natural"`), 4–30 seconds (default 12 s), `1080p` only at 0.088
  USD/s (reference media not billed), six aspect ratios (default `9:16`),
  optional `generate_audio` (default `true`) and `seed`, ranked #10 on `r2v`.
- **KIE `ai-music-api/speech` (Suno Speech)**: text-to-speech under `speech` at
  a flat 0.06 USD per request regardless of length. Fixes `customMode: true`
  (Advanced mode) and maps the prompt to `script` (1–5,000 trimmed characters)
  so the user's text is always spoken verbatim (whereas `customMode: false`
  takes a scene prompt and lets the model invent its own script), with optional
  `model` (`V6_MINI` default, `V6`, `V6_WILD`, `V6_1`, `V6_1_WILD`), `tone`
  (0–1,000 trimmed characters), `variety` (0–4), `vocalGender` (`f`/`m`,
  case-insensitive) and `backgroundMusic`. Handles the two-track `resultJson` /
  `response` track envelope (`data[].audio_url`) in KIE task completion and
  keeps the first audio track like `kie:ai-music-api/generate`.
- **KIE `bytedance/seed-audio-1-5-text-to-audio`**: spoken scenes with sound
  effects and music under `dialogue` (not `speech`), 0.00225 USD/s. The prompt
  (1–10,000 characters) must enclose the exact spoken words in quotes or
  `@apicity/kie` refuses the request; that rule is shown in plain words in
  `description` (model listing, composer, docs) and in `GenerationBody` before
  anything is sent. Supports three mutually exclusive modes: text only (`t2a`),
  up to 6 reference voice clips (`reference-voices`, 2–30 s each, 180 s total),
  or 1 scene image (`scene-image`); reference voices and a scene image cannot be
  combined. Output format `mp3` (default) or `wav`.
- **fal `mureka/v9.6/generate/song` and `mureka/v9.6/generate/instrumental`**:
  vocal music (#1 on `music-vocal`) and instrumental music (#3 on
  `music-instrumental`), following `fal:mureka/api/generate/*` with no `model`
  field. Both always send `num_outputs: 1` by default (counts above 1 are
  refused by `output-count.ts`), `output_format: "mp3"`, and optional
  `duration` (120–300 s). Song generation costs 0.15 USD with `lyrics` and 0.50
  USD from a prompt alone; instrumental generation costs 0.15 USD.
- **WaveSpeed `ace-music/ace-music-v1`**: hosted vocal and instrumental music
  (#2 on `music-vocal`), 0.15 USD per song, 1–2,000 character prompt, optional
  `lyrics` (up to 5,000 characters; omitting lyrics makes an instrumental),
  optional `duration` (30–360 s), and `mp3`, `wav` or `flac` output. Unrelated
  to the removed local ACE-Step runtime (`a05bb523`).

### Not built

- **`kie:nvidia/nemotron-3-5-transcribe`**: not catalogued; the generation
  catalog has no speech-to-text operation and Videobook transcribes with
  ElevenLabs Scribe.
- **No new provider**: `@apicity/bach` is not added; `bach:Bach-1.0-Pro` stays
  in `server/src/media/frontier-gaps.ts`.

Offline checks: `server/src/media/apicity-0346.test.ts`, updated
generation-input goldens, regenerated command docs and the full CI test suite.
No live provider was called.

## 81. Api City 0.34.7: OpenAI edits with several pictures, Mureka V9.6 on WaveSpeed, Mureka V9.5 duration and 2026-12-29 speech boards (2026-12-30)

Every `@apicity/*` floor is raised from `^0.34.6` to `^0.34.7` in
`package.json` and `server/package.json` (`vb-3o8tl`). No default model changes,
and no estimate, rank or visibility of an existing model moves.

### Changes under existing catalog models

- **OpenAI picture edits with two or more pictures** (all five `openai:` image
  models): 0.34.6 sent every picture as a form field with the same name,
  `image`, and OpenAI refuses that with HTTP 400 `duplicate_parameter`. 0.34.7
  sends a list as `image[]`, in order. `server/src/media/adapters/openai.ts`
  always hands over a list, so the bump alone repairs them;
  `apicity-0347.test.ts` reads the multipart form that `runOpenAiImage` sends.
  No live call: the OpenAI account has no credits, so nobody has seen this
  answer from OpenAI itself yet.
- **fal GPT Image 2.6 edit** (`openai/gpt-image-2.6/sunburst/edit` and
  `openai/gpt-image-2.6/flare/edit`): the two new request fields,
  `return_edit_state` and `encrypted_edit_state`, are withheld in
  `server/src/media/wire.ts`. They are neither options nor sent. OpenAI's own
  edit request gains `encrypted_edit_state` too; Videobook's OpenAI form is
  written by hand and does not offer it.
- **WaveSpeed Mureka V9.5** (`generate-bgm`, `generate-song`, `prompt-to-song`):
  a new optional `duration`, whole seconds from 120 to 300. The price stays
  0.225, 0.225 and 0.75 USD. The song routes cannot combine it with a file id
  (`reference_id`, `vocal_id`, and `melody_id` on `generate-song`). The package
  says so only in the field description, so `server/src/media/wavespeed.ts`
  refuses the combination before anything is sent.

### Frontier boards

- `tts` and `tts-clone` move to `2026-12-29`; other boards keep their dates.
  Qwen-Audio-4-TTS is #1 on both and no provider in Api City serves it, so there
  is nothing to map. On `tts` the other models move down one place (Eleven v4
  Turbo is #5, Eleven v4 #6) and Lightning V3.1 Pro leaves the top ten.
- The Mureka V9.6 rows of `music-vocal` (#1) and `music-instrumental` (#3) add
  the two WaveSpeed endpoints below.

### Models added

- **WaveSpeed `mureka-ai/mureka-v9.6/generate-song`** ("Mureka V9.6 Song"):
  0.225 USD a song, whatever the length. The text of the cell is the lyrics
  (1–5,000 characters); the style is the option `prompt` (up to 1,024
  characters), beside `duration` (120–300 s), `gender`, `output_format` (`mp3`,
  `wav`, `flac`) and the three file ids. The package itself refuses `duration`
  together with a file id, and that refusal is shown as it is. The rule makes
  `.omit`, `.pick` and `.partial` throw on this schema.
- **WaveSpeed `mureka-ai/mureka-v9.6/generate-bgm`** ("Mureka V9.6
  Instrumental"): 0.225 USD a track, 1–1,024 character prompt, `duration`
  (120–300 s) and the same three formats.
- **Families**: the instrumental shares its family with
  `fal:mureka/v9.6/generate/instrumental`, because the text means the same on
  both. The song does not share the family of `fal:mureka/v9.6/generate/song`:
  there the text is the style, here it would be sung. fal sells the same two
  models for 0.15 USD (a song from a prompt alone costs 0.50 USD there).

### Not built

- **Multi-turn image edits** (`return_edit_state` / `encrypted_edit_state`): the state, a text of up to 33 million characters, has to be kept next to the picture and every further turn bills more input tokens; the operator decides.

Offline checks: `server/src/media/apicity-0347.test.ts`, updated
generation-input goldens, regenerated command docs and the full CI test suite.
No live provider was called.
