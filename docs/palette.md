# Palette

Videobook is green on black. Every color in the UI comes from this page: the `:root` tokens in `src/index.css` and the notebook card tokens (`--wired-*`) in `src/components/videobook/NotebookWired.css`, which build on the root tokens. Design mockups use these values too.

To lighten or soften a color, use the token's RGB with an alpha, for example `rgba(114, 231, 170, 0.16)` for a green wash. Don't add a new hue. If a screen needs a color this page doesn't have, add it here first.

## Ground and surfaces

| Token | Value | Use |
|-------|-------|-----|
| `--surface-deep` | `#030907` | App background, notebook board, media behind pictures |
| `--surface` | `#04120c` | Panels |
| `--surface-raised` | `#07150e` | Raised panels |
| dock | `#05150d` | Dock title bars. The dock and chat input are `rgba(5, 21, 13, 0.8)` with `blur(10px)` so the board shows through |
| `--panel` / `--panel-soft` | `rgba(5, 18, 12, 0.94)` / `rgba(9, 30, 20, 0.76)` | Floating panels |
| `--line` / `--line-bright` | `rgba(101, 190, 145, 0.2)` / `rgba(120, 232, 174, 0.48)` | Borders and rules |

## Ink

| Value | Use |
|-------|-----|
| `#e1ffed` | Strongest text: values, addresses, hovered controls (`--control-fg-hover`). Use it wherever you would reach for white |
| `#d5f8e4` | Selected card ring, hovered rows (`--row-fg-hover`) |
| `#c6f2d8` | Body text on cards, control labels (`--control-fg`) |
| `#a9d6bf` | Secondary text (`--ink`) |
| `#7fa992` | Meta lines |
| `#6f9a82` | Small-caps labels |
| `#5b8770` | Addresses on empty grid squares |
| `#557764` | Decoration only (`--muted`). Below 4.5:1 on card surfaces, so use `#6f9a82` or lighter for text there |

## Accents

Each accent has one meaning. On the notebook board a medium keeps its color on card icons and prompt chips, and timeline audio clips are violet too. Link groups reuse these hues for a different purpose (see Link groups below).

| Family | Value | Light | Means |
|--------|-------|-------|-------|
| Green `--green` | `#72e7aa` | `#b5f5d2` | Primary actions (Generate, Run take), selection halo, posts and the route to them |
| Cyan `--cyan` | `#63c7d8` | `#a3e3ee` | Video, references and addresses in the dock |
| Amber | `#f4b740` | `#f7cb6e` | Images, attention, warnings |
| Violet | `#b794ff` | `#d2bcff` | Audio |
| Pink | `#e58ac2` | `#f0b3d8` | Review, snap guides |
| Red `--danger` | `#f07e7e` | `#f5a3a3` | Errors and destructive actions |

Controls use `--control-*`: border `rgba(114, 231, 170, 0.42)`, text `#c6f2d8`, background `rgba(4, 19, 12, 0.96)`, and on hover the `--green` border, `#e1ffed` text and `rgba(50, 145, 88, 0.4)` background. A primary action adds a green border, `#b5f5d2` text and a `rgba(50, 147, 91, 0.16)` background.

## Link groups

The notebook board shows which cells feed which generator as link groups instead of wires (`src/videobook/notebook-link-groups.ts`). Groups take the accents below in rotation, numbered in the order they first ran, so on the board these hues name a group rather than a medium. The number on the header and on the badges says the same thing without color.

Colors rotate cyan `#63c7d8`, violet `#b794ff`, amber `#f4b740`, pink `#e58ac2`. A group's header text (what happened) uses the light value of its hue: `#a3e3ee`, `#d2bcff`, `#f7cb6e`, `#f0b3d8`.

At rest a frame is filled at 7%, its header band at 13% and its outline at 55%, 1.5px. A frame that holds or uses the selected cell goes to 12%, 22% and 95% at 2px; the other frames and their headers fade to 32% opacity. A generator that has not run yet draws a dotted outline. The header number is a square in the group hue with `#030907` text; the actor is `#e1ffed` beside a `#a9d6bf` icon; the time and the why are `#a9d6bf`. Numbered badges on input cards use the group hue with `#030907` text.

The Group button's AI tag is `#b5f5d2` text on `rgba(114, 231, 170, 0.16)` with a `rgba(114, 231, 170, 0.35)` border.

## Notebook cards

| Token | Value | Use |
|-------|-------|-----|
| `--wired-bg` | `var(--surface-deep)` | Board ground |
| `--wired-band` | `#07140d` | Band behind a row in use |
| `--wired-band-post` / `-edge` | `#0a1d13` / `#1f4a33` | Band behind a post row |
| `--wired-well` / `-edge` | `#06110b` / `rgba(114, 231, 170, 0.08)` | Empty square |
| `--wired-cell` | `#0a1a12` | Card |
| `--wired-cell-gen` | `#0a1b13` | Generator card |
| `--wired-cell-post` | `#0b2016` | Post card |
| `--wired-border` | `#1b3527` | Card edge |
| `--wired-rule` | `#142a1e` | Rule under a card header |
| `--wired-dash` | `#385847` | Dashed drop targets and pending cards |
| `--wired-bar` | `#1d3a2b` | Progress tracks |
| `--wired-prompt-box` / `-edge` | `#06120c` / `#183022` | Generator prompt |

The media tokens (`--wired-video`, `--wired-image`, `--wired-audio`, `--wired-post`, `--wired-failed`, `--wired-review`) are the accents above.

## Not in the palette

- Slate, blue-gray or plain gray neutrals (`#151920`, `#272d37`, `#8792a2`, `#888`). Neutrals are green-tinted.
- Pure white text or strokes. Use `#e1ffed`.
- Stock framework colors such as `#22c55e`, `#ef4444`, `#22d3ee`, `#67e8f9` and `#3b82f6`. Use the matching accent.
- Blue, lime and magenta.

Exempt: black (`#000`, `rgba(0, 0, 0, …)`) for letterboxing behind video and for shadows; the categorical subject colors in `src/videobook/image-subject-map.ts`, which must stay distinct from each other; and rendered video content (`src/remotion`, on-screen graphics templates), which is the user's content rather than UI.
