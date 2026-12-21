import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AbsoluteFill, Artifact, IFrame, cancelRender, continueRender, delayRender, staticFile, useCurrentFrame } from "remotion";
import type { LyricFrameProbe, LyricVideoProps } from "./types.js";

interface EngineApi {
  frameLayers?: () => unknown;
  frameMissing?: string[];
  checkMedia?: () => Promise<unknown>;
  info?: () => Record<string, unknown>;
}

interface DeviceSpec {
  kind?: unknown;
  alias?: unknown;
  role?: unknown;
  keys?: unknown;
  defaults?: unknown;
  doc?: unknown;
  example?: unknown;
}

interface EngineWindow {
  booted?: Promise<boolean>;
  drawn?: (t: number) => Promise<string[]>;
  ENGINE?: EngineApi;
  SLOP?: { missing?: string[] };
  DEV?: { REG?: Record<string, DeviceSpec> };
  DEV_LOADING?: Promise<unknown>;
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface EngineSourceInput {
  projectDir: string;
  width: number;
  height: number;
  fps: number;
  cacheMiB: number;
}

function engineSource(input: EngineSourceInput): string {
  const project = new URL(`${input.projectDir.replace(/\/+$/, "")}/`, window.location.href).href;
  const query = new URLSearchParams({
    project,
    w: String(input.width),
    h: String(input.height),
    fps: String(input.fps),
    cache: String(input.cacheMiB),
  });
  return `${staticFile("lyric-engine/index.html")}?${query.toString()}`;
}

function plain(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as unknown;
  } catch {
    return null;
  }
}

async function deviceCatalogue(win: EngineWindow): Promise<unknown[]> {
  await win.DEV_LOADING;
  return Object.values(win.DEV?.REG ?? {}).map((spec) => plain({
    kind: spec.kind,
    aliases: spec.alias ?? [],
    role: spec.role,
    keys: spec.keys,
    defaults: spec.defaults ?? {},
    doc: spec.doc ?? null,
    example: spec.example ?? null,
  }));
}

async function engineInfo(win: EngineWindow, catalogue: boolean): Promise<Record<string, unknown>> {
  const engine = win.ENGINE;
  if (!engine?.info) return { ready: false };
  await engine.checkMedia?.();
  const info = { ...engine.info(), pageMissing: [...(win.SLOP?.missing ?? [])] };
  return catalogue ? { ...info, catalogue: await deviceCatalogue(win) } : info;
}

async function probeFrame(win: EngineWindow, frame: number, t: number, withInfo: boolean, catalogue: boolean): Promise<LyricFrameProbe> {
  if (!win.booted || !win.drawn) throw new Error("the lyric engine page did not load its timeline");
  await win.booted;
  const info = withInfo ? await engineInfo(win, catalogue) : null;
  const drawn = await win.drawn(t);
  const engine = win.ENGINE;
  return {
    frame,
    t,
    drawn,
    layers: engine?.frameLayers ? engine.frameLayers() : null,
    missing: [...(engine?.frameMissing ?? [])],
    ...(info ? { info } : {}),
  };
}

export const LyricVideoComposition: React.FC<LyricVideoProps> = (props) => {
  const frame = useCurrentFrame();
  const iframe = useRef<HTMLIFrameElement>(null);
  const loaded = useRef<Deferred>(deferred());
  const handle = useRef<number | null>(null);
  const [probe, setProbe] = useState<LyricFrameProbe | null>(null);
  const { projectDir, width, height, fps, cacheMiB } = props;
  const src = useMemo(() => engineSource({ projectDir, width, height, fps, cacheMiB }), [projectDir, width, height, fps, cacheMiB]);
  const onLoad = useCallback(() => loaded.current.resolve(), []);
  const t = props.times ? props.times[frame] ?? 0 : frame / props.fps;

  useLayoutEffect(() => {
    const id = delayRender(`lyric engine frame ${frame}`, { timeoutInMilliseconds: props.frameTimeoutMs });
    handle.current = id;
    let live = true;
    loaded.current.promise
      .then(() => probeFrame(iframe.current?.contentWindow as EngineWindow, frame, t, frame === props.infoFrame, props.catalogue))
      .then((next) => {
        if (live) setProbe(next);
      })
      .catch((error: unknown) => cancelRender(error instanceof Error ? error : new Error(String(error))));
    return () => {
      live = false;
    };
  }, [frame, t, props.infoFrame, props.catalogue, props.frameTimeoutMs]);

  useLayoutEffect(() => {
    if (!probe || probe.frame !== frame || handle.current === null) return;
    const id = handle.current;
    handle.current = null;
    continueRender(id);
  }, [probe, frame]);

  return (
    <AbsoluteFill style={{ backgroundColor: "#000000" }}>
      <IFrame
        ref={iframe}
        src={src}
        onLoad={onLoad}
        scrolling="no"
        style={{ width: props.width, height: props.height, border: 0, display: "block" }}
      />
      {probe && probe.frame === frame ? <Artifact filename={`p${frame}.json`} content={JSON.stringify(probe)} /> : null}
    </AbsoluteFill>
  );
};
