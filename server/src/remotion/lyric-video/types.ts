export interface LyricVideoProps extends Record<string, unknown> {
  projectDir: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  times: number[] | null;
  infoFrame: number | null;
  catalogue: boolean;
  cacheMiB: number;
  frameTimeoutMs: number;
}

export interface LyricFrameProbe {
  frame: number;
  t: number;
  drawn: string[];
  layers: unknown;
  missing: string[];
  info?: Record<string, unknown>;
}
