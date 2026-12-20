export const BUILTIN_SOUND_IDS = [
  "zoom_in", "zoom_out", "whoosh", "swish", "pop", "click", "ding", "impact", "riser", "glitch", "shutdown", "error",
  "boing", "cartoon_laugh", "fart", "clown_horn", "slide_whistle", "sparkle", "bonk",
  "cinematic_whoosh", "boom", "record_scratch", "sad_trombone", "rimshot",
  "wtf", "bruh", "gasp", "airhorn", "bleep",
  "cartoon_footsteps", "slip", "camera_shutter", "cash_register",
  "vine_boom", "oh_no", "tiptoes",
] as const;

export type BuiltinSoundId = typeof BUILTIN_SOUND_IDS[number];

/* Sounds that ship as a recording under ./recordings instead of being
   synthesized; everything else is rendered by ./synth.ts. */
export const BUILTIN_SOUND_RECORDINGS = {
  shutdown: "windows_shutdown.mp3",
  boing: "boing.mp3",
  cartoon_laugh: "cartoon_laugh.mp3",
  fart: "fart.mp3",
  clown_horn: "clown_horn.mp3",
  slide_whistle: "slide_whistle.mp3",
  sparkle: "sparkle.mp3",
  bonk: "bonk.mp3",
  cinematic_whoosh: "cinematic_whoosh.mp3",
  boom: "boom.mp3",
  record_scratch: "record_scratch.mp3",
  sad_trombone: "sad_trombone.mp3",
  rimshot: "rimshot.mp3",
  wtf: "wtf.mp3",
  bruh: "bruh.mp3",
  gasp: "gasp.mp3",
  airhorn: "airhorn.mp3",
  bleep: "bleep.mp3",
  cartoon_footsteps: "cartoon_footsteps.mp3",
  slip: "slip.mp3",
  camera_shutter: "camera_shutter.mp3",
  cash_register: "cash_register.mp3",
  vine_boom: "vine_boom.mp3",
  oh_no: "oh_no.mp3",
  tiptoes: "monkeys_spinning_monkeys.mp3",
} as const satisfies Partial<Record<BuiltinSoundId, string>>;

export type RecordedSoundId = keyof typeof BUILTIN_SOUND_RECORDINGS;
export type SynthSoundId = Exclude<BuiltinSoundId, RecordedSoundId>;

export function isRecordedSound(id: BuiltinSoundId): id is RecordedSoundId {
  return Object.hasOwn(BUILTIN_SOUND_RECORDINGS, id);
}

export const SYNTH_SOUND_IDS: readonly SynthSoundId[] = BUILTIN_SOUND_IDS.filter((id): id is SynthSoundId => !isRecordedSound(id));

interface BuiltinSound {
  id: BuiltinSoundId;
  title: string;
  description: string;
  durationSeconds: number;
  accentSeconds: number;
}

export const BUILTIN_SOUNDS: readonly BuiltinSound[] = [
  { id: "zoom_in", title: "Zoom in", description: "A rising rush swells into a close-up.", durationSeconds: 0.5, accentSeconds: 0.41 },
  { id: "zoom_out", title: "Zoom out", description: "A bright rush falls away into the distance.", durationSeconds: 0.5, accentSeconds: 0.09 },
  { id: "whoosh", title: "Whoosh", description: "A soft rush sweeps past from left to right.", durationSeconds: 0.45, accentSeconds: 0.225 },
  { id: "swish", title: "Swish", description: "A light high swipe punctuates a quick cut.", durationSeconds: 0.22, accentSeconds: 0.09 },
  { id: "pop", title: "Pop", description: "A rounded bubble pops with a quick pitch drop.", durationSeconds: 0.14, accentSeconds: 0.005 },
  { id: "click", title: "Click", description: "A crisp short tick marks a small action.", durationSeconds: 0.05, accentSeconds: 0.003 },
  { id: "ding", title: "Ding", description: "A clear bell rings out and gently fades.", durationSeconds: 1, accentSeconds: 0.005 },
  { id: "impact", title: "Impact", description: "A deep thump lands with a brief noisy edge.", durationSeconds: 0.6, accentSeconds: 0.01 },
  { id: "riser", title: "Riser", description: "A climbing tone and rush build anticipation.", durationSeconds: 1.5, accentSeconds: 1.425 },
  { id: "glitch", title: "Glitch", description: "Short digital bursts stutter between silent gaps.", durationSeconds: 0.3, accentSeconds: 0.01 },
  { id: "shutdown", title: "Shutdown", description: "The Windows shutdown chime, a recording.", durationSeconds: 3.24, accentSeconds: 0.02 },
  { id: "error", title: "Error", description: "Two short low tones mark an error.", durationSeconds: 0.35, accentSeconds: 0.02 },
  { id: "boing", title: "Boing", description: "A springy jaw-harp cartoon boing.", durationSeconds: 1.28, accentSeconds: 0.02 },
  { id: "cartoon_laugh", title: "Cartoon laugh", description: "A quick high-pitched cartoon giggle.", durationSeconds: 0.89, accentSeconds: 0.65 },
  { id: "fart", title: "Fart", description: "A comedic descending cartoon fart.", durationSeconds: 1.85, accentSeconds: 0.24 },
  { id: "clown_horn", title: "Clown horn", description: "Two honks from a rubber bulb clown horn.", durationSeconds: 0.9, accentSeconds: 0.2 },
  { id: "slide_whistle", title: "Slide whistle", description: "A classic slide whistle sweeping downward.", durationSeconds: 1.17, accentSeconds: 0.76 },
  { id: "sparkle", title: "Sparkle", description: "A bright bell chime with shimmering magic sparkles.", durationSeconds: 1.32, accentSeconds: 0.01 },
  { id: "bonk", title: "Bonk", description: "A hollow wooden cartoon head bonk.", durationSeconds: 0.45, accentSeconds: 0.01 },
  { id: "cinematic_whoosh", title: "Cinematic whoosh", description: "A deep dramatic transition whoosh.", durationSeconds: 1.13, accentSeconds: 0.25 },
  { id: "boom", title: "Boom", description: "A heavy dramatic bass boom hit.", durationSeconds: 2.69, accentSeconds: 0.19 },
  { id: "record_scratch", title: "Record scratch", description: "A sharp vinyl record needle scratch stop.", durationSeconds: 0.45, accentSeconds: 0.05 },
  { id: "sad_trombone", title: "Sad trombone", description: "A descending four-note wah-wah fail trombone.", durationSeconds: 4.5, accentSeconds: 0.53 },
  { id: "rimshot", title: "Rimshot", description: "A classic ba-dum-tss comedy drum punchline.", durationSeconds: 2.55, accentSeconds: 0.13 },
  { id: "wtf", title: "WTF", description: "A shocked explicit vocal reaction shouting what the f*** is that.", durationSeconds: 1.75, accentSeconds: 0.92 },
  { id: "bruh", title: "Bruh", description: "A deadpan spoken bruh meme reaction.", durationSeconds: 0.72, accentSeconds: 0.23 },
  { id: "gasp", title: "Gasp", description: "A sudden dramatic group gasp in shock.", durationSeconds: 0.9, accentSeconds: 0.38 },
  { id: "airhorn", title: "Airhorn", description: "A classic repeating DJ hype airhorn blast.", durationSeconds: 2.91, accentSeconds: 0.3 },
  { id: "bleep", title: "Bleep", description: "A crisp 1 kHz censor bleep tone.", durationSeconds: 0.5, accentSeconds: 0.09 },
  { id: "cartoon_footsteps", title: "Cartoon footsteps", description: "Sneaky comedic cartoon tiptoe footsteps.", durationSeconds: 3.5, accentSeconds: 1.3 },
  { id: "slip", title: "Slip", description: "A fast upward cartoon zip-slip whistle.", durationSeconds: 0.59, accentSeconds: 0.03 },
  { id: "camera_shutter", title: "Camera shutter", description: "A crisp mechanical DSLR camera shutter click.", durationSeconds: 0.38, accentSeconds: 0.25 },
  { id: "cash_register", title: "Cash register", description: "A classic cha-ching cash register drawer and bell.", durationSeconds: 1.42, accentSeconds: 0.3 },
  { id: "vine_boom", title: "Vine boom", description: "The Vine boom meme hit, a deep thud with a long echoing tail.", durationSeconds: 4.4, accentSeconds: 0.03 },
  { id: "oh_no", title: "Oh no", description: "The sung oh no, oh no, oh no no no no no TikTok fail hook.", durationSeconds: 5.51, accentSeconds: 0.07 },
  { id: "tiptoes", title: "Tiptoes", description: "Monkeys Spinning Monkeys by Kevin MacLeod, two minutes of sneaky comedy music (CC BY 4.0: credit him).", durationSeconds: 125.07, accentSeconds: 0.08 },
];

export function builtinSound(id: BuiltinSoundId): BuiltinSound {
  return BUILTIN_SOUNDS.find((sound) => sound.id === id)!;
}

export function builtinSoundId(text: string): BuiltinSoundId | null {
  const normalized = text.trim().toLowerCase().replace(/[\s-]+/gu, "_");
  return BUILTIN_SOUND_IDS.find((id) => id === normalized) ?? null;
}
