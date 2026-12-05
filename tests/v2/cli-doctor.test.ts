import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupCli, cliEnv, runCli, tempDir } from './cli-harness.js'
import { testBudget } from '../../server/src/test-budget.js'

interface DoctorCheck {
  id: string
  status: 'ok' | 'warn' | 'fail'
  detail: string
  remedy?: string
  required: boolean
}

async function writeProber(dir: string, version: string, libavformat: string): Promise<string> {
  const path = join(dir, 'ffprobe')
  await writeFile(path, ['#!/bin/sh', `printf '%s\\n' 'ffprobe version ${version}' 'libavformat    ${libavformat} / ${libavformat}'`, ''].join('\n'))
  await chmod(path, 0o755)
  return path
}

describe('videobook doctor', () => {
  afterEach(cleanupCli)

  it('checks the environment and reports machine-readable results', async () => {
    const home = join(await tempDir(), 'home')
    const result = await runCli(['doctor', '--json', '--home', home])
    expect(result.code, result.stdout + result.stderr).toBe(0)
    const report = JSON.parse(result.stdout) as { ok: boolean; checks: DoctorCheck[] }
    expect(report.ok).toBe(true)
    expect(report.checks.map((check) => check.id)).toEqual([
      'node', 'data-home', 'har-capture', 'library', 'ffmpeg', 'ffprobe', 'yt-dlp', 'research-proxy', 'remake-history', 'native-runtime', 'search-runtime', 'render-browser', 'one-password', 'provider-keys', 'owner',
    ])
    const byId = new Map(report.checks.map((check) => [check.id, check]))
    expect(byId.get('data-home')?.detail).toContain(`${home} (VIDEOBOOK_HOME)`)
    expect(byId.get('library')?.detail).toContain(join(home, 'books'))
    expect(byId.get('har-capture')?.detail).toContain(`off; ${join(home, 'har')}; writable: yes`)
    expect(byId.get('native-runtime')?.status).toBe('ok')
    expect(byId.get('remake-history')?.detail).toBe('never run')
    expect(byId.get('one-password')?.detail).toContain('not used')
    expect(byId.get('provider-keys')?.status).toBe('warn')
    expect(byId.get('owner')?.detail).toContain('not running')
  }, testBudget(60_000))

  it('reports configured media binaries, readable cookies and unresolved provider keys in JSON', async () => {
    const home = await tempDir()
    const dir = await tempDir()
    await writeFile(join(home, '.env'), "FAL_API_KEY='op://Example/FAL_API_KEY/pass{{word}}'\n", { mode: 0o600 })
    const ytdlp = join(dir, 'yt-dlp')
    await writeFile(ytdlp, [
      '#!/bin/sh',
      "printf '%s\\n' '[info] Available impersonate targets' 'Client          OS           Source' '--------------------------------------'",
      "printf '%s\\n' 'Chrome-136      Macos-15     curl_cffi' 'Safari-18.0     Ios-18.0     curl_cffi' 'Firefox         -            curl_cffi>=0.10 (unavailable)'",
      '',
    ].join('\n'))
    await chmod(ytdlp, 0o755)
    const cookies = join(dir, 'cookies.txt')
    await writeFile(cookies, '# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t2147483647\tsessionid\tsecret-session\n')

    const ffprobe = await writeProber(dir, 'n4.4.1', '58. 76.100')
    const result = await runCli(['doctor', '--json', '--home', home], cliEnv({
      VIDEOBOOK_FFPROBE_PATH: ffprobe, VIDEOBOOK_YTDLP_PATH: ytdlp, VIDEOBOOK_YTDLP_COOKIES: cookies,
    }))
    expect(result.code, result.stdout + result.stderr).toBe(0)
    const report = JSON.parse(result.stdout) as { checks: DoctorCheck[] }
    const byId = new Map(report.checks.map(check => [check.id, check]))
    expect(byId.get('one-password')?.status).toBe('warn')
    expect(byId.get('one-password')?.detail).toContain('FAL_API_KEY from op://Example/FAL_API_KEY/pass{{word}} (malformed op:// reference)')
    expect(byId.get('provider-keys')?.detail).not.toContain('FAL_API_KEY (')
    expect(byId.get('yt-dlp')).toMatchObject({ status: 'ok', detail: `${ytdlp} (VIDEOBOOK_YTDLP_PATH); impersonation: chrome, safari; cookies: ${cookies}` })
    expect(result.stdout + result.stderr).not.toContain('secret-session')
    expect(byId.get('ffprobe')).toMatchObject({ status: 'warn', required: true, remedy: 'Install FFmpeg 6.0 or newer and set VIDEOBOOK_FFPROBE_PATH to its ffprobe.' })
    expect(byId.get('ffprobe')?.detail).toContain(`ffprobe version n4.4.1 (VIDEOBOOK_FFPROBE_PATH: ${ffprobe}); libavformat 58.76.100 reads format duration from mvhd`)
  }, testBudget(60_000))

  it('prints the saved history, supported ffprobe and redacted research proxy in the text report', async () => {
    const home = await tempDir()
    const checkedAt = '2026-12-03T08:30:00.000Z'
    await writeFile(join(home, 'app-state.json'), JSON.stringify({ values: {
      'trending.remake.lastHistoryLookup': { checkedAt, httpStatus: 200, matchCount: 1, matchesStoredRequestId: true },
    } }))
    const ffprobe = await writeProber(home, 'n6.0', '60.  3.100')
    const result = await runCli(['doctor', '--home', home], cliEnv({
      VIDEOBOOK_FFPROBE_PATH: ffprobe, VIDEOBOOK_YTDLP_PATH: join(home, 'no-yt-dlp'),
      VIDEOBOOK_RESEARCH_PROXY: 'http://exit-user:exit-secret@127.0.0.1:18080',
    }))
    expect(result.code, result.stdout + result.stderr).toBe(0)
    expect(result.stdout.split('\n').filter(line => line.includes('Remake history'))).toEqual([
      expect.stringContaining(`${checkedAt} · HTTP 200, 1 matching request, matches saved ID`),
    ])
    expect(result.stdout).toMatch(/^ok\s+Research proxy\s+http:\/\/127\.0\.0\.1:18080; one more try through it for research downloads TikTok refuses with status code 10231$/mu)
    expect(result.stdout.match(/Research proxy/gu)).toHaveLength(1)
    expect(result.stdout + result.stderr).not.toContain('exit-secret')
    expect(result.stdout).toMatch(/ok\s+ffprobe\s+ffprobe version n6\.0 \(VIDEOBOOK_FFPROBE_PATH: /u)
    expect(result.stdout).not.toContain('reads format duration from mvhd')
  }, testBudget(60_000))

  it('warns with remedies for unreadable cookies and an unusable research proxy', async () => {
    const dir = await tempDir()
    const result = await runCli(['doctor', '--home', dir], cliEnv({
      VIDEOBOOK_YTDLP_PATH: join(dir, 'no-yt-dlp'), VIDEOBOOK_YTDLP_COOKIES: join(dir, 'missing-cookies.txt'),
      VIDEOBOOK_RESEARCH_PROXY: 'socks5://127.0.0.1:18080',
    }))
    expect(result.code, result.stdout + result.stderr).toBe(0)
    expect(result.stdout).toMatch(/warn\s+yt-dlp\s+.*no-yt-dlp \(VIDEOBOOK_YTDLP_PATH\); impersonation: none; cookies: .*missing-cookies\.txt \(not readable\)/u)
    expect(result.stdout).toContain('fix: Point VIDEOBOOK_YTDLP_COOKIES at a readable Netscape cookies file, or unset it.')
    expect(result.stdout).toMatch(/^warn\s+Research proxy\s+VIDEOBOOK_RESEARCH_PROXY is not an http:\/\/ address; research downloads go direct$/mu)
    expect(result.stdout).toContain('fix: Set VIDEOBOOK_RESEARCH_PROXY to an http://host:port address, or unset it.')
  }, testBudget(60_000))

  it('fails with the install remedy when ffmpeg cannot run', async () => {
    const home = join(await tempDir(), 'home')
    const result = await runCli(['doctor', '--home', home], cliEnv({
      VIDEOBOOK_FFMPEG_PATH: '/nonexistent/ffmpeg', VIDEOBOOK_YTDLP_PATH: join(home, 'no-yt-dlp'), VIDEOBOOK_RESEARCH_PROXY: '',
    }))
    expect(result.stdout).toMatch(/^ok\s+Research proxy\s+not set; research downloads go direct$/mu)
    expect(result.code).toBe(1)
    expect(result.stdout).toMatch(/FAIL\s+ffmpeg\s+\/nonexistent\/ffmpeg did not run/u)
    expect(result.stdout).toContain('npm install -g videobook --allow-scripts=ffmpeg-static,ytdlp-nodejs,@dolthub/doltlite,usearch,onnxruntime-node,esbuild')
  }, testBudget(60_000))
})
