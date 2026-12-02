# Video goals

`/goal` makes a short: a real-looking phone video of 5 to 60 seconds that
stars the person in the images the brief mentions, or the person the brief
describes when it mentions none. That person never speaks.

**Source images.** Every image the brief mentions is a source image, used as
it is: the frame keeps each person exactly as photographed (face, hair, build
and clothes) and whatever else the brief takes from the picture. The first 12
usable images are kept. A brief with no image plans the person from its own
words; there is no main character to set up and no character sheet to make.

**From a video.** Initial analysis resolves the brief against this book's saved
defaults, preserving source shots when requested and identifying the interval
that changes. It chooses an action-relevant frame, with the middle of the
longest shot as a fallback, captured locally at no cost. Give an exact time
with `@a1 at 3s`. Further videos are skipped with a note. The source
images supply the person's identity; the extracted frame supplies the pose,
camera and scene. For example, `/goal make a 12s clip based on @a1 but with @a2
holding the umbrella for a monitor lizard, realistic` first replaces the man,
then replaces the dog with a monitor lizard in a separate image edit, then
animates that reviewed picture.

**Starting a short.** Enter an idea such as `/goal he waits for a bus in the
rain`; no @mention is needed. Name a length such as `20 seconds` (5 to 60, 12
by default), or ask for `square` or `landscape` (portrait 9:16 by default).
Empty cells, audio, pending outputs and unreadable media are skipped, and
notes above the plan name each skipped mention and the extracted frame.

Lengths outside 5–60 seconds are clamped to that range. Extra quoted beats get
segments where they fit, or are folded into the last beat. The planner writes
the title, a replacement prompt, a twist prompt and one beat per clip for a
video source. Quote `replace: "…"`, `twist: "…"` and `video: "…"` to write the
three steps yourself and skip paid prompt writing. Local initial analysis still
checks the recipe. `frame: "…"` is an alias for the twist;
`beat 1: "…"` and later beat numbers specify individual clips. Without an OpenAI
key, the brief itself supplies a reviewable plan, with a note explaining how
to enable the planner.

**Initial analysis.** Before creative generation, the plan saves source hashes,
cached scene and sample evidence, explicit action/reveal timing, source preparation,
reference limits, reusable reviewed images, sound and branding, estimates and
unresolved decisions. Explicit brief instructions override book defaults. Source
remixes default to original sound; natural mouth movement for eating is allowed
without new dialogue. Prepare and review the proposed overlay removal while
retaining physical signs and printing. Warm analysis and later stages reuse
unchanged evidence. **Use these defaults for this book** saves preferences for
future goals; it does not start a paid run.

**Review.** The goal panel has a tab per stage. Manual mode retains each paid
step's approval and estimate:

1. **Replace character:** GPT Image 2.6 replaces the main person in the
   extracted frame using the source images or brief. This same edit clears
   added captions, stickers, underlines, credits, watermarks and shade while
   keeping printing physically on objects. The pose, scene, animals and props
   stay in place. Review this result before the next edit.
2. **Twist:** a separate GPT Image 2.6 edit takes only the reviewed replacement
   and makes one funny, physically believable change. The person's identity
   and the surrounding scene stay consistent. Review this still before video.
3. **Video:** MiniMax H3 Max uses the original video for motion and setting and
   the reviewed twist image for appearance, following the beat's timing.
   Review both references before generation. Regenerate a result, revise
   it with feedback, or select an earlier version. Changing an earlier edit
   marks dependent results out of date and requires regeneration.
4. **Finish:** uses the selected take and the sound and branding saved during
   initial analysis. A preserved-source remix assembles the kept shots and
   reviewed action window first. Original audio follows its source timeline,
   with excess trimmed and a short track padded with silence. Generated sound
   is muted unless **Generated sound** or **Mix original and generated** is selected.
   Saved branding includes the accepted template or starter, handle, image layers,
   placement and timing. Its optional burned title has
   a big Thai headline and an English line under it, in the watermark's title
   block. Type them, or click **Write title**, which shows its estimate first
   and asks Astra for three options from the short's brief, title, beats and
   source images; pick one, edit it and save. A changed title finishes again
   from the reviewed take, never over the earlier burn. When the saved look
   has no headline, the title stays disabled. **Use current book branding**
   adopts a newly saved look; ordinary book edits leave this goal's saved look
   intact. Audio and branding edits keep reviewed images, takes and action
   windows and rerun only finishing. A failed finish retains its working copy
   and shows progress so it can be retried without video generation. Finishing
   produces a preview, without posting or publishing. To add a cold open, use `/edit` on the
   finished video.

A brief without a video keeps the simpler **Frame → Video → Finish** flow.
Saved storyboard shorts keep their **Storyboard → Frame → Video → Finish**
flow, cleanup models, prompts and versions. Their cleanup still removes
on-screen graphics from every saved frame and offers the other cleanup model
when a frame fails. If a frame still has no clean image after an attempt,
**Leave this frame out** skips it (keeping at least one frame, and using the
first remaining clean frame as the Frame step's reference) and **Put this frame
back** returns it to be cleaned.

Shorts saved before source images keep their main character on a read-only
**Character** tab and keep their stored prompts; they still continue and
finish.

**Revising.** A revision is an instruction of up to 2000 characters for a
replacement, twist, saved storyboard frame or clip. You can include @mentions: they become
cell labels (or bare addresses when unresolved) before the planner reads them.
Before the paid step, the planner's model rewrites that step's prompt or beat to follow it, replacing any
sentence the instruction contradicts instead of adding the instruction beside
it, and the short keeps the rewritten prompt. Revising uses `OPENAI_API_KEY`
and is billed like planning.

**Continuations.** A short longer than 15 seconds is planned as up to four
clips. Each clip after the first is an H3 Max Extend continuation of the clip
before it, with its own beat, estimate and approval. **Add a beat** on the
Video tab appends a clip while the short has fewer than 4 clips and at most 60
seconds. Changing the frame or an earlier clip marks the later clips out of
date, and the next approval regenerates from the first stale one.

**Always added.** Three rule lines are appended to every frame and clip prompt
and shown read-only under **Always added**: a candid phone photo look for the
frame, real-time phone footage filmed by someone off screen for the clips, and
silence. The person never speaks: no dialogue, voiceover, narration, singing
or music, while natural ambient sound stays. Planned beats call the camera the
camera, so the person holds a phone only when the brief gives them one.

**Output checks.** New analyzed goals run local checks when a selected frame,
clip or final render becomes ready. They check decoding, current inputs,
duration and frames, and the final assembly and sound recipe. The initial
analysis saves action and shot-cut sample times. **Review against brief** is
an optional paid review of identity, added overlays, action and reveal timing;
it shows the actual sample times, uncertainty and targeted corrections.
Physical signs and natural eating are allowed. Samples do not certify every
frame or audio content. File readiness and brief compliance remain separate.
The complete image-input price is unavailable, so the review is labelled
unknown and requires an explicit paid request. Unchanged media and constraints
reuse the saved review, including refusals, without another paid submission.
Missing credentials preserve local checks and manual review.

**Automatic continuation.** Enable **Offer automatic continuation for this recipe**,
set a USD allowance, then **Run reviewed recipe**. This approves the saved recipe
and currently selected images. New images stop for review by default. The runner
reuses compatible reviewed work, checks each result, and continues eligible
steps through local assembly, sound and branding to a final preview. It retains
reservations, recorded spend and remaining allowance across reloads and resumes.
Pause stops future submissions; already submitted work remains available.

Changed inputs, source/action review, failed or unverified checks, account errors,
unknown prices and insufficient allowance stop the run. Estimates are not a
provider billing cap; actual cost can exceed them. H3's lower-bound quote currently
requires manual video approval. Optional visual review and titles also require
explicit requests. A no-dialogue goal using generated sound requires listening
to that sound before automatic finishing. Restarts and download recovery use the
saved provider task, and confirmed account failures do not rotate upload hosts.
New analyzed goals have zero automatic creative retries, including no second
paid corrective planning request. Explicit manual retries remain available.

**Earlier AI-tell check.** On saved plans, **Check for AI tells** looks at the frame, or at
four frames of a clip's new footage, beside the first source image when there
is one, and lists up to five findings, warnings first: extra or fused fingers,
garbled text, waxy skin, warped objects, drift from the source image, or mouth
movement that reads as speech. It is billed like planning and never blocks a
step.

**Models and keys.** Replacement and twist use GPT Image 2.6, and clips use
MiniMax H3 Max, through fal with `FAL_API_KEY`. The new single-frame flow does
not require Kie. Saved storyboards retain their Seedream 5.5 Edit cleanup on
Kie (`KIE_API_KEY`) or Nano Banana 2.1 cleanup on fal, with the option to switch
one failed frame to the other model.
Planning, revising and the AI-tell check use `OPENAI_API_KEY`; a brief that
quotes every step needs no planning. Without that key an unquoted brief uses
the reviewable plain plan described above. A short's clips and finished video
skip transcription. H3 Max is billed per requested second, so its estimates
are lower bounds and read "at least". GPT Image 2.6 and Nano Banana 2.1 use
fal's historical average, which needs `FAL_ADMIN_API_KEY`; without it they show
their estimate as unavailable. Saved Seedream cleanup uses Kie's per-frame rate.

**Earlier goals.** Goals saved by earlier versions of `/goal` stay in their
notebooks as read-only tiles. Their panel lists their images and videos by
address, opens a cell when you click its address, and plays the finished video
when there is one. They can be dismissed but not generated again.

Goal notebooks keep separate rows for references (source images and extracted
frames), the goal tile and its generators, image versions (replacement, twist and saved storyboard
frames), and clip versions. **Stop goal** stops the remaining work;
requests already submitted may still finish.
