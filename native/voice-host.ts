// Installed into packages/server/src only for the pinned native build.
import { Context, Effect, Stream } from "effect"
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http"
export { installed } from "./voice-runtime.js"
export { pairedRequest } from "./middleware/authorization"

type RequestInfo = Pick<HttpServerRequest.HttpServerRequest, "url" | "method" | "headers">
export type Host = {
  suspend?(): Promise<() => void>
  desktop?(body: AsyncIterable<Uint8Array>): Promise<Response>
  paired(request: RequestInfo): string | undefined
  handle(request: RequestInfo & { body: () => AsyncIterable<Uint8Array> }): Promise<Response | undefined>
  dispose(): Promise<void>
}

export const Current = Context.Reference<Host | undefined>("OpenCode/VoiceHost", {
  defaultValue: () => undefined,
})

export const duringReload = <A,E,R>(reload: Effect.Effect<A,E,R>) =>
  Effect.flatMap(Current, host => Effect.acquireUseRelease(
    Effect.promise(async () => host?.suspend ? host.suspend() : () => {}),
    () => reload,
    resume => Effect.sync(resume),
  ))

// Only called after native redemption. Never pass the session token to Voice.
export const paired = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
  const host = yield* Current
  if (!host) return
  yield* HttpEffect.appendPreResponseHandler((_req, response) =>
    Effect.sync(() => {
      if (response.status !== 200) return response
      try {
        const cookie = host.paired(request)
        if (!cookie) return response
        return response.pipe(
          HttpServerResponse.setHeader("set-cookie", cookie),
          HttpServerResponse.setHeader("cache-control", "no-store"),
        )
      } catch {
        return response
      }
    }),
  )
})

export function serve(host: Host, request: HttpServerRequest.HttpServerRequest, desktop = false) {
  return Effect.tryPromise(async () => {
    const response = desktop ? await host.desktop!(Stream.toAsyncIterable(request.stream)) : await host.handle({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: () => Stream.toAsyncIterable(request.stream),
    })
    if (!response) return HttpServerResponse.empty({ status: 404 })
    const options = { status: response.status, headers: Object.fromEntries(response.headers) }
    if (!response.body) return HttpServerResponse.empty(options)
    return HttpServerResponse.uint8Array(new Uint8Array(await response.arrayBuffer()), options)
  }).pipe(Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 503 }))))
}
