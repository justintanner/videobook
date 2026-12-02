# Books, notebooks and cells

A book contains one or more notebooks. A notebook is a directed graph of
typed cells:

- prompt
- character
- scene
- image
- video

Connections carry outputs into named inputs. Runs are explicit and queued, and
their cell order and resulting asset/entity references are recorded. New books
begin with a `Main` notebook.

Project names are lowercase slugs with hyphens: `My Café Project` becomes
`my-cafe-project`. Creation and rename use the same normalization in the UI,
MCP API, and engine. Existing names are converted when the library opens;
collisions receive numeric suffixes while existing slugs keep their names.
Book IDs, notebooks, and media stay attached to the same project.

The frontend is a green notebook-first workspace with book and notebook
pickers, a typed cell canvas, a music video editor, a library picker above chat, jobs, history,
storage health, and provider settings.

Assets carry editable tags across three automatic facets — people, places and
editing — plus free-form custom tags, with exact filtering in the Library and
over MCP. See [docs/asset-tags.md](asset-tags.md).

## Composer Actions in small windows

Open **Actions** beside the command input to search by name, slash command or
description. Use the arrow keys to move through results, or Home and End to
jump to either end. Choosing a result puts its command in the input for review.

At widths up to 600px, each row puts the name and slash command on one line
when they fit, with a preview underneath. Wider windows up to 500px tall put
the preview in a second column. Both layouts give each row at least 44px of
height and keep the category, result count and close button above the list.
[320 × 640 example](images/composer-actions-narrow.png) ·
[667 × 375 example](images/composer-actions-short.png)

The preview uses the first sentence and fits at most two lines. For example,
`/trending` shows “Schedule or sample TikTok research.” Search still matches
the full description, including country defaults and source names. When an
action requires an open project or notebook, the row shows that requirement.
