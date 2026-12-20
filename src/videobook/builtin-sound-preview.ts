import airhornUrl from '../../server/src/sound-effects/recordings/airhorn.mp3'
import bleepUrl from '../../server/src/sound-effects/recordings/bleep.mp3'
import boingUrl from '../../server/src/sound-effects/recordings/boing.mp3'
import bonkUrl from '../../server/src/sound-effects/recordings/bonk.mp3'
import boomUrl from '../../server/src/sound-effects/recordings/boom.mp3'
import bruhUrl from '../../server/src/sound-effects/recordings/bruh.mp3'
import cameraShutterUrl from '../../server/src/sound-effects/recordings/camera_shutter.mp3'
import cartoonFootstepsUrl from '../../server/src/sound-effects/recordings/cartoon_footsteps.mp3'
import cartoonLaughUrl from '../../server/src/sound-effects/recordings/cartoon_laugh.mp3'
import cashRegisterUrl from '../../server/src/sound-effects/recordings/cash_register.mp3'
import cinematicWhooshUrl from '../../server/src/sound-effects/recordings/cinematic_whoosh.mp3'
import clownHornUrl from '../../server/src/sound-effects/recordings/clown_horn.mp3'
import fartUrl from '../../server/src/sound-effects/recordings/fart.mp3'
import gaspUrl from '../../server/src/sound-effects/recordings/gasp.mp3'
import monkeysSpinningMonkeysUrl from '../../server/src/sound-effects/recordings/monkeys_spinning_monkeys.mp3'
import ohNoUrl from '../../server/src/sound-effects/recordings/oh_no.mp3'
import recordScratchUrl from '../../server/src/sound-effects/recordings/record_scratch.mp3'
import rimshotUrl from '../../server/src/sound-effects/recordings/rimshot.mp3'
import sadTromboneUrl from '../../server/src/sound-effects/recordings/sad_trombone.mp3'
import slideWhistleUrl from '../../server/src/sound-effects/recordings/slide_whistle.mp3'
import slipUrl from '../../server/src/sound-effects/recordings/slip.mp3'
import sparkleUrl from '../../server/src/sound-effects/recordings/sparkle.mp3'
import vineBoomUrl from '../../server/src/sound-effects/recordings/vine_boom.mp3'
import windowsShutdownUrl from '../../server/src/sound-effects/recordings/windows_shutdown.mp3'
import wtfUrl from '../../server/src/sound-effects/recordings/wtf.mp3'
import { isRecordedSound, type BuiltinSoundId, type RecordedSoundId } from '../../server/src/sound-effects/catalog'
import { renderBuiltinSound } from '../../server/src/sound-effects/synth'
import { encodeWav } from '../../server/src/sound-effects/wav'

const RECORDING_URLS: Record<RecordedSoundId, string> = {
  shutdown: windowsShutdownUrl,
  boing: boingUrl,
  cartoon_laugh: cartoonLaughUrl,
  fart: fartUrl,
  clown_horn: clownHornUrl,
  slide_whistle: slideWhistleUrl,
  sparkle: sparkleUrl,
  bonk: bonkUrl,
  cinematic_whoosh: cinematicWhooshUrl,
  boom: boomUrl,
  record_scratch: recordScratchUrl,
  sad_trombone: sadTromboneUrl,
  rimshot: rimshotUrl,
  wtf: wtfUrl,
  bruh: bruhUrl,
  gasp: gaspUrl,
  airhorn: airhornUrl,
  bleep: bleepUrl,
  cartoon_footsteps: cartoonFootstepsUrl,
  slip: slipUrl,
  camera_shutter: cameraShutterUrl,
  cash_register: cashRegisterUrl,
  vine_boom: vineBoomUrl,
  oh_no: ohNoUrl,
  tiptoes: monkeysSpinningMonkeysUrl,
}

const urls = new Map<BuiltinSoundId, string>()

export function builtinSoundUrl(id: BuiltinSoundId): string {
  if (isRecordedSound(id)) return RECORDING_URLS[id]
  const cached = urls.get(id)
  if (cached) return cached
  const bytes = new Uint8Array(encodeWav(renderBuiltinSound(id)))
  const url = URL.createObjectURL(new Blob([bytes.buffer], { type: 'audio/wav' }))
  urls.set(id, url)
  return url
}
