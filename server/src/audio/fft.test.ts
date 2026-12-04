import { expect, it } from "vitest";
import { fftInPlace } from "./fft.js";

it("transforms a bin-centered sine into one spectral peak", () => {
  const size = 1024;
  const real = Float64Array.from({ length: size }, (_, index) => Math.sin(2 * Math.PI * 8 * index / size));
  const imaginary = new Float64Array(size);
  fftInPlace(real, imaginary);
  const magnitudes = real.slice(0, size / 2).map((value, bin) => Math.hypot(value, imaginary[bin]!));
  expect(magnitudes.indexOf(Math.max(...magnitudes))).toBe(8);
});
