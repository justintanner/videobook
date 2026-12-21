<h1 align="center">
  <img src="docs/images/readme/banner.svg" alt="Videobook" width="820">
</h1>

<p align="center">
  <a href="#status"><img alt="Status: pre-alpha" src="https://img.shields.io/badge/status-pre--alpha-f0a35e?style=flat-square&labelColor=04120c"></a>
  <a href="https://www.npmjs.com/package/videobook"><img alt="npm version" src="https://img.shields.io/npm/v/videobook?style=flat-square&labelColor=04120c&color=72e7aa"></a>
  <a href="https://github.com/justintanner/videobook/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/justintanner/videobook/ci.yml?branch=main&style=flat-square&labelColor=04120c&label=CI"></a>
  <a href="server/README.md#requirements"><img alt="Node.js 22 or newer" src="https://img.shields.io/node/v/videobook?style=flat-square&labelColor=04120c&color=72e7aa"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/npm/l/videobook?style=flat-square&labelColor=04120c&color=72e7aa"></a>
  <a href="https://modelcontextprotocol.io"><img alt="Model Context Protocol server" src="https://img.shields.io/badge/MCP-server-63c7d8?style=flat-square&labelColor=04120c"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-can-do">What you can do</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#development">Development</a>
</p>

> [!WARNING]
> **Videobook is pre-alpha.** It is under active development: expect breaking changes between releases, rough edges and unfinished features. Try it, but don't rely on it yet for work you can't redo.

Videobook is a local-first notebook studio for generative video. Prompts, images, clips, audio, characters and scenes are cells on a grid. Connections carry one cell's output into another, running a generator stacks its takes under the prompt that made them, and every change to a book is saved as a revision you can rewind to.

It installs as one `videobook` command that serves a web UI for working by hand and an MCP server, so agents such as Claude Code can drive the same notebook with the same tools.

<p align="center">
  <img src="docs/images/readme/workspace.webp" alt="A Videobook notebook: five earlier prompt versions and the current generator across the top row, the take each prompt produced beneath it, and the generator editor showing the model, the prompt, the request payload and a cost estimate" width="100%">
</p>

## Quick start

Videobook needs Node.js 22 or newer and about 800 MB of disk. It runs on macOS, Linux and Windows x64; the [platform notes](server/README.md#platform-notes) list the caveats.

```bash
npm install -g videobook
videobook doctor      # checks Node, media binaries, native modules and keys
videobook             # web UI and MCP server at http://127.0.0.1:3001/
```

The server starts without any provider keys, and a tool that needs one says which. Add the keys you have in **Settings**, or from the shell:

```bash
videobook config set FAL_API_KEY <your-key>
```

To drive Videobook from an agent, register its stdio server:

```bash
claude mcp add videobook -- videobook mcp
```

The [package README](server/README.md) covers install scripts under npm 12, every command, where data lives, provider keys and 1Password.

## What you can do

- **Generate and compare takes.** Run image, video and audio models from fal, KIE, OpenAI, xAI, ElevenLabs and other providers on one grid. Each prompt version keeps its own column of takes, with a cost estimate before you spend. See the [model catalog](docs/generation-models.md).
- **Finish the edit.** Add titles, credits, QR codes and watermarks over a live preview, subtitle and dub into other languages, and reframe for 9:16, 1:1 or 16:9. See [on-screen graphics](docs/on-screen-graphics.md) and [dubbing](docs/dubbing.md).
- **Make lyric videos.** Turn a song, its lyrics and footage from a book into a beat-locked lyric video: every sung word on screen as it is sung, a graphic that explains each line, and every cut on a beat, drawn by [Claudia](https://github.com/anabologyco-maker/claudia-bot)'s lyric engine. See [lyric music videos](docs/music-videos.md).
- **Find anything.** Search every book by text, by image or by video with local models, and filter by [tags](docs/asset-tags.md).
- **Publish and measure.** Post to X now or on a schedule, hand a clip to your phone, and track how each post performs. See [posts and results](docs/posts.md).
- **Research what is trending.** Keep a daily TikTok research timetable that ranks clips, downloads them and files them into dated books; your agent or cron decides when it runs. See [research books](docs/research-books.md).
- **Work by chat or voice.** The command composer has a slash action for everything on the grid, and [voice chat](docs/voice-chat.md) works hands-free. See the [command reference](docs/command-reference.md).
- **Bring your agent.** Every action is one of more than 200 MCP tools, so Claude Code and other MCP clients work in the notebook you have open in the browser.

<table>
  <tr>
    <td width="50%"><img src="docs/images/readme/graphics.webp" alt="The on-screen graphics editor: a video preview with a title, a second line and a handle, the template picker, text settings and the layer timeline"></td>
    <td width="50%"><img src="docs/images/readme/library.webp" alt="The Assets library: a search box with text, image and video modes above a grid of image and video thumbnails"></td>
  </tr>
  <tr>
    <td align="center"><sub>On-screen graphics: titles, credits and watermarks over a live preview</sub></td>
    <td align="center"><sub>Assets: search every book by text, image or video</sub></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
    ui["Web UI"] --> server
    agents["MCP agents"] --> server
    cli["videobook CLI"] --> server
    server["Videobook server<br/>MCP tools and job queue"] --> books[("Books<br/>versioned notebooks and media")]
    server --> providers["Model providers"]
    server --> render["FFmpeg and Remotion<br/>local rendering"]
```

- **Books, notebooks and cells.** A book holds one or more notebooks. A notebook is a grid of typed cells that you address like a spreadsheet (`@a1`, `@b6`), and connections carry one cell's output into another's named input.
- **Rounds.** A generator's takes stack under the prompt that produced them. Change the prompt and the next takes start a new column, so a row reads as the history of an idea.
- **Local-first storage.** Books live on your disk, in `~/.videobook` by default. Each book is its own versioned store, built on [`videobook-engine`](https://www.npmjs.com/package/videobook-engine), and exports to a single archive. Media can also be backed up to object storage.
- **One server, three ways in.** The same server backs the web UI, MCP over HTTP or stdio, and `videobook run <tool>` from a shell.

[Books, notebooks and cells](docs/concepts.md) explains the model, and [Architecture](docs/architecture.md) describes the subsystems.

## Documentation

| | Page | What it covers |
|---|------|----------------|
| **Guides** | [Install and commands](server/README.md) | Installing the package, every `videobook` command, the data home, provider keys and platform notes |
| | [Books, notebooks and cells](docs/concepts.md) | The product model and the command composer |
| | [On-screen graphics](docs/on-screen-graphics.md) | Titles, credits, QR codes, watermarks, templates and reframing |
| | [Dubbing](docs/dubbing.md) | Translating a video into other languages |
| | [Lyric music videos](docs/music-videos.md) | Song analysis, a storyboard on beats and a rendered lyric video, from a song file to a post |
| | [Posts and results](docs/posts.md) | Publishing clips and comparing how they perform |
| | [Research books](docs/research-books.md) | Scheduled TikTok trend research |
| | [Voice chat](docs/voice-chat.md) | Speaking to the composer |
| | [Asset tags](docs/asset-tags.md) | Tag facets and exact filtering |
| **Reference** | [Command reference](docs/command-reference.md) | Every MCP tool and slash action |
| | [Generation models](docs/generation-models.md) | The model catalog, with [notes](docs/model-notes.md) on the picker and cost estimates |
| | [Storage](docs/storage.md) | Revisions, portable book archives and object storage |
| | [Configuration](docs/configuration.md) | Environment variables, media binaries, downloads and local search models |
| | [Diagnostics](docs/diagnostics.md) | The logging policy and opt-in provider captures |
| **Contributing** | [Development](docs/development.md) | Running from source, the local request policy, quality gates and releases |
| | [Architecture](docs/architecture.md) | How the frontend, server, storage and main subsystems fit together |
| | [AGENTS.md](AGENTS.md) | Rules for coding agents working in this repository |

## Development

Working from source needs Node.js 22 or newer and ffmpeg.

```bash
git clone https://github.com/justintanner/videobook.git
cd videobook
npm ci
npm run dev:local     # web UI on http://localhost:5173, MCP server on port 3001
```

`npm run lint` and `npm run test` gate every change. [Development](docs/development.md) has the rest.

## Status

- **Pre-alpha.** Releases are frequent and can change commands, the interface and behavior without a deprecation period. The [changelog](server/CHANGELOG.md) records each one.
- **Platforms.** macOS on Apple Silicon is the primary platform. Intel Macs, Linux and Windows x64 are supported, with the caveats in the [platform notes](server/README.md#platform-notes).
- **Local and single-user.** The server listens on `127.0.0.1` only and has no user authentication, so do not expose it to other machines.
- **Your provider accounts.** Generation runs on your own provider keys. Videobook shows estimates before paid steps, but an estimate is not a billing cap.

## License

[MIT](LICENSE)
