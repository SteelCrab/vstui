// A fake Open VSX server for tests: search, metadata and VSIX downloads.

import type { Server } from "bun"

export type FakeExtension = { namespace: string; name: string; version: string; description?: string; downloads?: number; vsix: Uint8Array }

export type FakeGallery = { url: string; requests: string[]; stop: () => void }

export function fakeGallery(extensions: FakeExtension[]): FakeGallery {
  const requests: string[] = []
  const server: Server<undefined> = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url)
      requests.push(`${url.pathname}${url.search}`)
      const base = `http://127.0.0.1:${server.port}/api`
      const info = (e: FakeExtension) => ({
        namespace: e.namespace,
        name: e.name,
        version: e.version,
        displayName: `${e.name} display`,
        description: e.description ?? "",
        downloadCount: e.downloads ?? 0,
        files: { download: `${base}/${e.namespace}/${e.name}/${e.version}/file/${e.namespace}.${e.name}-${e.version}.vsix` },
      })
      if (url.pathname === "/api/-/search") {
        const query = (url.searchParams.get("query") ?? "").toLowerCase()
        const size = Number(url.searchParams.get("size") ?? 20)
        const hits = extensions.filter((e) => `${e.namespace}.${e.name} ${e.description ?? ""}`.toLowerCase().includes(query))
        return Response.json({ offset: 0, totalSize: hits.length, extensions: hits.slice(0, size).map(info) })
      }
      const parts = url.pathname.split("/").filter(Boolean)
      const found = extensions.find((e) => e.namespace === parts[1] && e.name === parts[2])
      if (!found) return new Response("not found", { status: 404 })
      if (parts.length === 3) return Response.json(info(found))
      if (parts[4] === "file") return new Response(new Blob([found.vsix.slice()]))
      return new Response("not found", { status: 404 })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/api`, requests, stop: () => void server.stop(true) }
}
