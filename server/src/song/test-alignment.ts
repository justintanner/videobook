import type { AlignmentCharacter, AlignmentResponse, AlignmentWord } from "./align.js";

export interface ScriptedWord {
  start: number;
  end: number;
}

export function forcedAlignmentResponse(text: string, timeOf: (index: number) => ScriptedWord, loss = 0.7): AlignmentResponse {
  const words: AlignmentWord[] = [];
  const characters: AlignmentCharacter[] = [];
  let index = 0;
  text.split("\n").forEach((row, rowIndex) => {
    row.split(" ").forEach((token, position) => {
      const time = timeOf(index);
      if (rowIndex > 0 && position === 0) {
        const at = timeOf(index - 1).end;
        words.push({ text: "\r", start: at, end: at + 0.001, loss: 1.85 }, { text: "\n", start: at + 0.001, end: time.start, loss: 1.45 });
        characters.push({ text: "\r", start: at, end: at + 0.001 }, { text: "\n", start: at + 0.001, end: time.start });
      } else if (position > 0) {
        const at = timeOf(index - 1).end;
        words.push({ text: " ", start: at, end: time.start, loss: 0.4 });
        characters.push({ text: " ", start: at, end: time.start });
      }
      words.push({ text: token, start: time.start, end: time.end, loss: 0.5 + (index % 10) / 20 });
      const step = (time.end - time.start) / token.length;
      [...token].forEach((character, k) => characters.push({ text: character, start: time.start + k * step, end: time.start + (k + 1) * step }));
      index += 1;
    });
  });
  return { characters, words, loss };
}
