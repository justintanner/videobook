import { createB2 as b2 } from "@apicity/b2";
import { capturedProvider } from "./har-capture.js";

export function createB2(options: Parameters<typeof b2>[0]): ReturnType<typeof b2> {
  return capturedProvider("b2", (fetch) => b2({ ...options, fetch }), options?.fetch);
}
