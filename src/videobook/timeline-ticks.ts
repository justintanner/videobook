const TICK_INTERVALS_SECONDS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600] as const

export type TimelineTick = {
  label: string
  percent: number
  seconds: number
}

function tickLabel(seconds: number, fractional: boolean): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds - minutes * 60
  const secondsText = fractional
    ? rest.toFixed(1).padStart(4, '0')
    : String(Math.round(rest)).padStart(2, '0')
  return `${minutes}:${secondsText}`
}

function tickInterval(durationSeconds: number, maxTicks: number): number {
  return TICK_INTERVALS_SECONDS.find((interval) => durationSeconds / interval <= maxTicks - 1)
    ?? TICK_INTERVALS_SECONDS[TICK_INTERVALS_SECONDS.length - 1]
}

export function timelineTicks(durationSeconds: number, maxTicks = 9): TimelineTick[] {
  if (!(durationSeconds > 0)) return []
  const interval = tickInterval(durationSeconds, Math.max(2, maxTicks))
  const count = Math.floor(durationSeconds / interval + 1e-9)
  return Array.from({ length: count + 1 }, (_, index) => {
    const seconds = index * interval
    return {
      label: tickLabel(seconds, interval < 1),
      percent: (seconds / durationSeconds) * 100,
      seconds,
    }
  })
}
