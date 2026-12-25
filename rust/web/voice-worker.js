// No cache of authenticated pages, redirects, API responses or audio.
const home = new URL("./", self.location.href)
if (home.pathname === "/" || self.registration.scope !== home.href)
  throw Error("Voice requires its own directory")
self.addEventListener("fetch", event => {
  const r = event.request
  if (r.method !== "GET" || r.mode !== "navigate" || r.url !== home.href) return
  event.respondWith(fetch(r).catch(() => new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Voice · Offline</title>
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:1rem/1.5 system-ui;
margin:12vh auto;padding:1rem;max-width:28rem}a{display:inline-block;padding:1rem 0}</style>
<main><h1>Voice is offline</h1><p>Live is off. Your microphone is not recording.
Reconnect to your paired PC to continue.</p><a href="./">Try again</a></main></html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
    },
  })))
})
