import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/client";

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

type Picture = {
  data: string;
  mimeType: string;
};

type PictureTarget = {
  tool: string;
  out?: string;
  cwd: string;
};

function picturesOf(result: CallToolResult): Picture[] {
  return result.content.flatMap((item) => item.type === "image" ? [{ data: item.data, mimeType: item.mimeType }] : []);
}

function numbered(path: string, index: number, count: number): string {
  if (count === 1) return path;
  const extension = extname(path);
  return `${path.slice(0, path.length - extension.length)}-${index + 1}${extension}`;
}

function picturePath(target: PictureTarget, picture: Picture, index: number, count: number, stamp: number): string {
  if (target.out !== undefined) return numbered(resolve(target.cwd, target.out), index, count);
  const extension = EXTENSIONS[picture.mimeType] ?? ".bin";
  return numbered(join(tmpdir(), `videobook-${target.tool}-${stamp}${extension}`), index, count);
}

export async function savePictures(result: CallToolResult, target: PictureTarget): Promise<string[]> {
  const pictures = picturesOf(result);
  const stamp = Date.now();
  const paths = pictures.map((picture, index) => picturePath(target, picture, index, pictures.length, stamp));
  await Promise.all(pictures.map((picture, index) => writeFile(paths[index]!, Buffer.from(picture.data, "base64"))));
  return paths;
}
