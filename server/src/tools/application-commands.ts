import type { Command } from "./video-editing-command-contract.js";

type Parameter = Command["params"][number];

const text = (name: string, description: string, required = true): Parameter => ({ name, description, required, type: "string" });
const number = (name: string, description: string, required = true): Parameter => ({ name, description, required, type: "number" });
const track = text("track_id", "Sequence track");

function command(name: string, description: string, params: Parameter[] = [], example?: string, aliases: string[] = []): Command {
  return {
    command: name, description, params, example: example ?? name, category: "action",
    icon: "Play", size: "default", variant: "default", chevron: "right", exposure: "composite", aliases,
  };
}

export const APPLICATION_COMMANDS: Command[] = [
  command("/rough-cut", "Review a rough cut built from notebook media", [number("min_shot_frames", "Shortest shot in frames; default 30", false), number("max_shot_frames", "Longest shot in frames; default 120", false), number("max_repeats_per_artifact", "Times one clip may repeat; default 1", false)], "/rough-cut 30 120 1"),
  command("/track-add", "Add a video, audio or caption track", [text("kind", "video, audio or caption"), text("name", "Display name", false)], "/track-add audio Music"),
  command("/track-remove", "Remove an empty sequence track", [track]),
  command("/export", "Export the current sequence", [text("aspect", "16:9, 9:16 or 1:1", false), text("captions", "burned, sidecar or omit", false)], "/export --aspect 16:9 --captions burned", ["/export-sequence", "/final"]),
];
