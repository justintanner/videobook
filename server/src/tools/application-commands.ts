import type { Command } from "./video-editing-command-contract.js";

type Parameter = Command["params"][number];

const text = (name: string, description: string, required = true): Parameter => ({ name, description, required, type: "string" });
const track = text("track_id", "Sequence track");

function command(name: string, description: string, params: Parameter[] = [], example?: string, aliases: string[] = []): Command {
  return {
    command: name, description, params, example: example ?? name, category: "action",
    icon: "Play", size: "default", variant: "default", chevron: "right", exposure: "composite", aliases,
  };
}

export const APPLICATION_COMMANDS: Command[] = [
  command("/track-add", "Add a video, audio or caption track", [text("kind", "video, audio or caption"), text("name", "Display name", false)], "/track-add audio Music"),
  command("/track-remove", "Remove an empty sequence track", [track]),
  command("/export", "Export the current sequence", [text("aspect", "16:9, 9:16 or 1:1", false), text("captions", "burned, sidecar or omit", false)], "/export --aspect 16:9 --captions burned", ["/export-sequence", "/final"]),
];
