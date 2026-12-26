# Configuration

The package README ([server/README.md](../server/README.md)) covers the data home, provider keys and 1Password setup for an installed `videobook`. This page adds the settings that a source checkout and the media tools read. The storage variables are in [storage.md](storage.md).

## Environment file and credentials

Provider credentials continue to use the existing `@apicity` integrations.
See `.env.tpl` for the default 1Password references. You can add optional keys in Settings.
`VIDEOBOOK_ENV_PATH` selects the local environment file used by Settings.
In a source checkout it defaults to the repository's `.env`, books default to
`books/`, and application state to `runtime/app-state.json`. An installed
package keeps all three in `~/.videobook` instead; `VIDEOBOOK_HOME` moves that
data home. Set `VIDEOBOOK_HOME` and `VIDEOBOOK_ENV_PATH` in the shell, because
they choose which `.env` is read. These also allow isolated application fixtures.
Outside `op run`, values that are `op://` references and the vault named by
`VIDEOBOOK_OP_VAULT` resolve through the 1Password CLI when a server starts;
`VIDEOBOOK_OP_SERVICE_TOKEN` names the service-account token, for example
`env:OP_SERVICE_ACCOUNT_TOKEN`.

## Connect X

Set `X_CLIENT_ID` and `X_CLIENT_SECRET` on the Videobook server. In the
[X Developer Console](https://console.x.com/), open the app's user
authentication settings and register the callback URLs you use.

| Where you start the connection | Callback URL |
| --- | --- |
| **Connect X** on vb.superlzy.com | `https://vb.superlzy.com/api/x/callback` |
| Local Videobook, the default `connect_service` call or `npm run mint:x-token` | `http://127.0.0.1:8765/callback` |

Keep both entries if you use the same X app locally and on the hosted site.
For another authenticated HTTPS proxy, set `VIDEOBOOK_X_CALLBACK_ORIGIN` to
its exact origin, such as `https://video.example`, and register that origin
with `/api/x/callback` appended. This replaces the default hosted origin.
The proxy must route the callback to the same Videobook process as `/mcp`
and preserve the query string. Keep the proxy's login check on both routes.

Choose **Connect X** in Settings and approve the request in the new tab.
If the link expires or you change a callback URL, start a fresh connection.

## Chat and analysis providers

In **Settings → Chat & analysis**, select a provider and model for each task. Add any missing credentials under **API keys**. The selectors disable providers without a configured key.

**Chat** routes composer requests. The browser saves the choice and sends it with each `chat` request. OpenAI GPT-6 Astra is the default when its key is set. Otherwise the first configured chat route becomes the default. The old `gpt-6-astra` selection still selects `openai:gpt-6-astra`.

**Analysis** handles text, images and video frames, including notebook analysis, descriptions, prompt rewriting, translation and subtitle placement. The server saves one choice for all projects. The default is OpenAI GPT-5.6 Sol. Changing this setting applies to future jobs. A missing analysis key does not switch the job to another provider. A different provider or model can require fresh analysis.

| Provider | API key | Billing | Chat and analysis routes | Additional routes |
|----------|---------|---------|--------------------------|-------------------|
| Kie | `KIE_API_KEY` | Pay-per-use API | `kie:gpt-6-3-astra`, `kie:gpt-6-astra` | `kie:gpt-5-6-sol` for analysis, `kie:claude-opus-5-5` for chat |
| OpenAI | `OPENAI_API_KEY` | Plan credits + API | `openai:gpt-6.3-astra`, `openai:gpt-6-astra` | `openai:gpt-5.6-sol` for analysis |
| xAI | `XAI_API_KEY` | Pay-per-use API | `xai:grok-4.7` | |
| Google AI Studio | `GEMINI_API_KEY` | Plan credits + API | `gemini:gemini-4-neon` | |
| Google Vertex AI | `GOOGLE_API_KEY` | Pay-per-use API | `google:gemini-4-neon` | |
| Anthropic | `ANTHROPIC_API_KEY` | Plan credits + API | | `anthropic:claude-opus-5-5`, `anthropic:claude-fable-5-2` for chat |

With `npm run dev`, the 1Password template loads the Gemini API key from `op://Apicity/GEMINI_API_KEY/password` and the Vertex AI key from `op://Apicity/GOOGLE_API_KEY/password`. Restart the dev server after changing these references.

Videobook distinguishes three provider billing modes:

- **Usage plan** — included in a flat/quota subscription at $0 per call (`Flow2API`).
- **Plan credits + API** — eligible subscriptions grant monthly API credits or tokens before pay-per-use API billing applies:
  - **OpenAI**: [ChatGPT Pro ($100/$200/$500/mo) and Business ($20–$100/seat, up to $500/mo)](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions) include monthly API credits when linked to your API org (no rollover); opt-in data sharing also adds 250K–1M complimentary daily tokens.
  - **Google AI Studio**: [Google AI Pro ($10/mo), Ultra 5x ($40/mo), and Ultra 20x ($100/mo)](https://aistudio.google.com/docs/google-ai-plans#claim-api-credits) include monthly Gemini API credits (valid 12 months) for paid `GEMINI_API_KEY` keys. Vertex AI (`GOOGLE_API_KEY`) uses a separate endpoint and billing setup.
  - **Anthropic**: [Claude Max ($100/mo), Ultra ($200/mo), and Team ($20–$100/seat, up to $500/mo)](https://support.anthropic.com/en/articles/11090124-monthly-api-credits-for-max-ultra-and-team-plans) include monthly Claude API credits when linked to a Claude Console org (no rollover).
  - **ElevenLabs**: [Subscriptions include monthly credits](https://elevenlabs.io/pricing) shared across web and API with pay-as-you-go overflow.
- **Pay-per-use API** — every call bills at provider API rates or prepaid API credits (`Kie`, `xAI`, `Google Vertex AI`, `FAL`, `DashScope`, `MachGen`, `WaveSpeed`, `Nunchux`).

`list_chat_models` reports billing, Apicity rates, plan credit allowances, and key availability for both selectors. `estimate_cost` uses OpenAI and Anthropic forecasts where available. For unsupported paid routes it identifies the substitute forecast, GPT-6 Astra for chat or GPT-5.6 Sol for analysis.

**Media services** includes Flow2API for Nano Banana 3 and Omni generation. Media generation, transcription, live video review and tools that explicitly request a specific service keep their own provider settings.

## API credits

**Settings → API credits** shows OpenAI, Google AI Studio and xAI regardless of the models you select. Use **View balance** to check [OpenAI credit grants](https://platform.openai.com/settings/organization/billing/credit-grants) or [Google AI Studio billing](https://aistudio.google.com/billing). The monthly plan amounts describe what eligible subscriptions include. If you use Vertex AI, check [Google Cloud credits](https://console.cloud.google.com/billing/credits) separately.

For xAI, set `XAI_API_KEY` under **API keys** and `XAI_MANAGEMENT_API_KEY` under **xAI balance access**. Use a [management key](https://docs.grok.com/developers/management-api-guide) with billing read access for the same team. The development template reads both keys from the Apicity vault.

Opening Settings or choosing **Refresh** checks the team linked to the API key. Videobook shows the [posted prepaid balance](https://docs.grok.com/developers/rest-api-reference/management/billing) in USD and the time of the check. When the current invoice preview matches that balance, **Estimated remaining** subtracts the prepaid credits already used this cycle. If the preview is unavailable, the posted balance may still include credits spent this cycle. Check [xAI billing](https://console.x.ai/team/default/billing) for the provider's figure.

On a host that already collects balances, set `VIDEOBOOK_PROVIDER_BALANCES_FILE` to its JSON snapshot. Videobook then lists every provider in the snapshot, with the time of each reading, and does not ask Kie, ElevenLabs or xAI for a balance itself. If the snapshot is missing or more than three hours old, Videobook reads its own balances as usual.

## Media binaries

`VIDEOBOOK_FFMPEG_PATH`, `VIDEOBOOK_FFPROBE_PATH` and `VIDEOBOOK_YTDLP_PATH`
override the bundled media binaries; without them the server falls back to
`ffmpeg`, `ffprobe` and `yt-dlp` on PATH when a bundled binary is missing or
built for another CPU.
The bundled arm64 Mac `ffprobe` is FFmpeg 4.4.1, the newest published build.
Probers older than FFmpeg 6.0 read the format duration from the `mvhd` atom, so
a file whose tracks all start late reports that delay as extra duration.
`videobook doctor` warns about such a prober; set `VIDEOBOOK_FFPROBE_PATH` to a
newer `ffprobe` to avoid it.

## TikTok and URL downloads

`VIDEOBOOK_YTDLP_COOKIES` names a Netscape-format cookies file for TikTok
downloads. Each download gives yt-dlp a private copy, so the file only needs to
be readable and is never rewritten; `videobook doctor` shows its path, never its
contents, next to the impersonation targets the yt-dlp build supports. TikTok
downloads use `--impersonate chrome` when available, start at least 5 seconds
apart within a book, and retry HTTP 403, 429, 5xx and network failures up to
three times with backoff. A failed download keeps its reason, the failure class
and the tail of yt-dlp's message without its cookie instructions, in the
artifact's `download-failure` metadata.
If TikTok requires sign-in, select the failed cell. **Open TikTok post** opens the
original post, and **Choose video file** imports a saved copy into that cell.
To use a dedicated Chrome sign-in, launch Chrome with its own `--user-data-dir`,
sign in to TikTok there, and set `VIDEOBOOK_YTDLP_CHROME_PROFILE` to the absolute
path of its profile directory (for example, `/path/to/videobook-chrome/Default`).
Restart Videobook after changing the setting. **Retry with Chrome** uses that
profile for the selected TikTok download. On macOS, Keychain may ask for
permission to read Chrome's encrypted cookies. **Retry download** uses the normal
download configuration, including `VIDEOBOOK_YTDLP_COOKIES` when set. Each
recovery keeps the original cell and artifact ID.

`VIDEOBOOK_RESEARCH_PROXY` names an `http://host:port` proxy for two kinds of
refused download. The first is a ranked clip of scheduled TikTok research whose
download TikTok refuses with status code 10231 (the post is shown only in its
home region): it gets one more try through the proxy. Before that try the
server asks
`https://www.cloudflare.com/cdn-cgi/trace` through the proxy, inside an HTTPS
tunnel (`CONNECT www.cloudflare.com:443`) with normal certificate checks, and
uses the proxy only if the answer's `loc=` country is the research schedule's
country. The whole check has a 10-second limit and sends nothing to port 80, so
a proxy that allows only port 443 is enough.
The try repeats the same yt-dlp request with `--proxy` added, starts at least
5 seconds after the direct try and is stopped after 3 minutes. If it fails, or
the check does not pass, the download fails with the usual `geo-blocked` reason.

The second is a link you add (not a research download) that the site answers
with a bot check, as YouTube does for many server addresses ("Sign in to confirm
you're not a bot"). It gets one more try through the proxy as well. The server
makes the same trace request first and continues when the proxy answers, from
any country. The try repeats the yt-dlp request with `--proxy` added, for the
video file too, and is stopped after 15 minutes. If the proxy does not answer,
the download fails with the site's refusal followed by
`(not retried through the exit: …)`. If the try fails, it fails with what the
try reported followed by `(retried through the exit)`.

No other download uses the proxy. Unset, the default, leaves every download
direct. `videobook doctor` shows whether it is set, without any credentials in
the address.

Set `VIDEOBOOK_YTDLP_CHROME_ON_LOGIN=1` alongside the dedicated profile to
enable automatic recovery for TikTok links you add to Videobook. If TikTok asks
for sign-in, the same import tries the profile once and continues in the
original cell. Scheduled TikTok research uses its own download settings.

Chat and voice URL downloads start immediately without an approval preview and
keep the whole source clip. Chat accepts only the URL for an import; trimming
is a separate edit after downloading. Audio extraction also starts immediately
without an approval preview, including extraction from notebook video cells.

## Search

Search is plain text search over a per-book index; it uses no models and
downloads nothing. The index holds each asset's label, prompt, analysis
description, on-screen text, scene descriptions and transcript. A match is a
case-insensitive substring: every word of the query must appear somewhere in
the asset's indexed text, and text in double quotes must appear exactly.
Results are ordered by the date the asset was created, newest first.

An asset is indexed when it is imported or generated and again when its
analysis, captions or transcript change (`search_index` jobs). A book last
opened by a release that searched with local models gets its index built once,
by a `rebuild_search_index` job that the first search in that book starts;
that search returns what is already indexed, and the Assets panel repeats it
when the job ends. The index is local state: it is not part of a book's
history, its archive or its backup, and it is rebuilt from the book.

Search, index jobs and ingest status use local media only, even when remote storage is configured. Missing media fails a `search_index` job with `MEDIA_MISSING` and retrieval instructions, and an index rebuild reports the asset as not indexed; the source asset remains ready. Retrieve the file explicitly before retrying. Library browsing does not download absent files to generate previews. History restores commit the requested metadata and defer unavailable media hydration. Explicit file retrieval, copying, and backup retain their normal storage behavior.
