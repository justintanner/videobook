import type { RequestHandler } from "express";
import { extname } from "node:path";

const ASSET_NAME = /^\/[A-Za-z0-9][\w.-]*$/u;

export function precompressedAssets(assetsDir: string): RequestHandler {
  return (req, res, next) => {
    if ((req.method !== "GET" && req.method !== "HEAD") || !ASSET_NAME.test(req.path)) {
      next();
      return;
    }
    res.vary("Accept-Encoding");
    if (req.headers.range !== undefined || req.acceptsEncodings("br") !== "br") {
      next();
      return;
    }
    res.type(extname(req.path));
    res.sendFile(`${req.path.slice(1)}.br`, {
      root: assetsDir,
      headers: { "Content-Encoding": "br" },
      maxAge: "1y",
      immutable: true,
      acceptRanges: false,
    }, (error) => {
      if (error && !res.headersSent) next();
    });
  };
}
