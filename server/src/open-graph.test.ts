import { describe, it, expect } from "vitest";
import { extractOpenGraph } from "./open-graph.js";

describe("extractOpenGraph", () => {
  it("extracts standard Open Graph and Twitter Card tags and decodes HTML entities", () => {
    const html = `<!doctype html>
      <html lang="en-US">
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="Rock &amp; Roll &#39;26 &mdash; Live">
          <meta property="og:description" content="Watch &quot;Best Moments&quot; tonight">
          <meta property="og:type" content="video.other">
          <meta property="og:url" content="https://example.com/watch/1">
          <meta property="og:site_name" content="ExampleVideo">
          <meta property="og:locale" content="en_GB">
          <meta property="og:video" content="https://example.com/v/1.mp4">
          <meta property="og:image" content="https://cdn.example.com/poster.jpg">
          <meta property="og:image:width" content="1280">
          <meta property="og:image:height" content="720">
          <meta property="og:image:type" content="image/jpeg">
          <meta name="twitter:card" content="summary_large_image">
          <meta name="twitter:site" content="@example">
          <meta name="twitter:creator" content="@creator">
          <meta name="twitter:title" content="Twitter Title">
          <meta name="twitter:description" content="Twitter Description">
          <meta name="twitter:image" content="https://cdn.example.com/twitter.jpg">
          <link rel="shortcut icon" href="/favicon.ico">
        </head>
        <body></body>
      </html>`;

    expect(extractOpenGraph(html)).toEqual({
      ogTitle: "Rock & Roll '26 — Live",
      ogDescription: 'Watch "Best Moments" tonight',
      ogType: "video.other",
      ogUrl: "https://example.com/watch/1",
      ogSiteName: "ExampleVideo",
      ogLocale: "en_GB",
      ogVideo: "https://example.com/v/1.mp4",
      ogImage: {
        url: "https://cdn.example.com/poster.jpg",
        width: "1280",
        height: "720",
        type: "image/jpeg",
      },
      twitterCard: "summary_large_image",
      twitterSite: "@example",
      twitterCreator: "@creator",
      twitterTitle: "Twitter Title",
      twitterDescription: "Twitter Description",
      twitterImage: "https://cdn.example.com/twitter.jpg",
      favicon: "/favicon.ico",
    });

    expect(extractOpenGraph(Buffer.from(html, "utf8"))).toEqual(extractOpenGraph(html));
  });

  it("picks the highest-resolution og:image and preserves order on ties", () => {
    const multiSized = `<html><head>
      <meta property="og:image" content="https://cdn.example.com/small.jpg">
      <meta property="og:image:width" content="320">
      <meta property="og:image:height" content="180">
      <meta property="og:image" content="https://cdn.example.com/maxres.jpg">
      <meta property="og:image:width" content="1920">
      <meta property="og:image:height" content="1080">
      <meta property="og:image" content="https://cdn.example.com/medium.jpg">
      <meta property="og:image:width" content="640">
      <meta property="og:image:height" content="360">
    </head></html>`;

    expect(extractOpenGraph(multiSized).ogImage).toEqual({
      url: "https://cdn.example.com/maxres.jpg",
      width: "1920",
      height: "1080",
    });

    const unsized = `<html><head>
      <meta property="og:image" content="https://cdn.example.com/first.jpg">
      <meta property="og:image" content="https://cdn.example.com/second.jpg">
    </head></html>`;

    expect(extractOpenGraph(unsized).ogImage).toEqual({
      url: "https://cdn.example.com/first.jpg",
    });
  });

  it("falls back through og:image:secure_url, og:image:url, and twitter:image", () => {
    expect(extractOpenGraph(`
      <meta property="og:image:secure_url" content="https://cdn.example.com/secure.jpg">
      <meta property="og:image:width" content="800">
    `).ogImage).toEqual({
      url: "https://cdn.example.com/secure.jpg",
      width: "800",
    });

    expect(extractOpenGraph(`
      <meta property="og:image:url" content="https://cdn.example.com/url.jpg">
    `).ogImage).toEqual({
      url: "https://cdn.example.com/url.jpg",
    });

    expect(extractOpenGraph(`
      <meta name="twitter:image:src" content="https://cdn.example.com/tw.jpg">
    `).ogImage).toEqual({
      url: "https://cdn.example.com/tw.jpg",
    });

    expect(extractOpenGraph(`
      <meta property="og:image:width" content="1200">
      <meta property="og:image" content="https://cdn.example.com/after-width.jpg">
    `).ogImage).toEqual({
      url: "https://cdn.example.com/after-width.jpg",
      width: "1200",
    });
  });

  it("ignores meta tags inside HTML comments, scripts, and empty content attributes", () => {
    const html = `<html><head>
      <!-- <meta property="og:title" content="Commented Title"> -->
      <!-- <meta property="og:image" content="https://cdn.example.com/comment.jpg"> -->
      <script>
        const fake = '<meta property="og:title" content="Script Title"><meta property="og:image" content="https://cdn.example.com/script.jpg">';
      </script>
      <meta property="og:title" content="   ">
      <meta property="og:image" content="">
      <title>Real Page Title</title>
    </head><body>
      <div id="description"><script>ignore me</script>Body description</div>
    </body></html>`;

    expect(extractOpenGraph(html)).toEqual({
      ogTitle: "Real Page Title",
      ogDescription: "Body description",
    });
  });

  it("applies title, description, canonical, and locale fallbacks in order", () => {
    expect(extractOpenGraph(`
      <html lang="th">
        <head>
          <meta name="title" content="Head Meta Title">
          <meta name="description" content="Head Meta Description">
          <link rel="canonical" href="https://example.com/canonical">
          <link rel="icon" href="https://example.com/icon.png">
        </head>
        <body><h1 class="post-title">Post Heading</h1></body>
      </html>
    `)).toEqual({
      ogTitle: "Head Meta Title",
      ogDescription: "Head Meta Description",
      ogUrl: "https://example.com/canonical",
      ogLocale: "th",
      favicon: "https://example.com/icon.png",
    });

    expect(extractOpenGraph(`
      <html>
        <head><meta itemprop="description" content="Schema Description"><meta itemprop="inLanguage" content="ja"></head>
        <body><h1 class="hero-title"><a href="/a">Heading Title</a></h1></body>
      </html>
    `)).toEqual({
      ogTitle: "Heading Title",
      ogDescription: "Schema Description",
      ogLocale: "ja",
    });

    expect(extractOpenGraph(`
      <html>
        <head>
          <meta name="twitter:title" content="Card Title">
          <meta name="twitter:description" content="Card Description">
          <title>Site Title</title>
        </head>
      </html>
    `)).toEqual({
      twitterTitle: "Card Title",
      twitterDescription: "Card Description",
      ogTitle: "Card Title",
      ogDescription: "Card Description",
    });
  });

  it("returns an empty object for empty or malformed HTML", () => {
    expect(extractOpenGraph("")).toEqual({});
    expect(extractOpenGraph("<<<not valid html")).toEqual({});
  });
});
