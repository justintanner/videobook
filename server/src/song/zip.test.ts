import { describe, expect, it } from "vitest";
import { writeTestZip } from "./test-zip.js";
import { readZipEntries } from "./zip.js";

describe("readZipEntries", () => {
  it("reads stored and deflated entries in archive order", () => {
    const drums = Buffer.from("ID3 drums ".repeat(400));
    const bass = Buffer.from("ID3 bass ".repeat(300));
    const archive = writeTestZip([
      { name: "bass.mp3", data: bass },
      { name: "stems/", data: Buffer.alloc(0) },
      { name: "drums.mp3", data: drums, deflate: true },
    ]);

    const entries = readZipEntries(Buffer.concat([archive]));

    expect(entries.map((entry) => entry.name)).toEqual(["bass.mp3", "drums.mp3"]);
    expect(entries[0]!.data.equals(bass)).toBe(true);
    expect(entries[1]!.data.equals(drums)).toBe(true);
  });

  it("finds the directory behind an archive comment", () => {
    const archive = writeTestZip([{ name: "vocals.mp3", data: Buffer.from("voice") }]);
    const comment = Buffer.from("made by a test");
    archive.writeUInt16LE(comment.length, archive.length - 2);

    expect(readZipEntries(Buffer.concat([archive, comment])).map((entry) => entry.data.toString())).toEqual(["voice"]);
  });

  it("refuses data that is not a ZIP archive or fails its checksum", () => {
    expect(() => readZipEntries(Buffer.from("not an archive at all, just some bytes"))).toThrow(/not a ZIP file/u);
    const archive = writeTestZip([{ name: "other.mp3", data: Buffer.from("other stem") }]);
    archive[30 + "other.mp3".length] ^= 0xff;
    expect(() => readZipEntries(archive)).toThrow(/fails its checksum/u);
  });
});
