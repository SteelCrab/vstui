import { afterEach, describe, expect, test } from "bun:test"
import { Gallery } from "../src/extensions/gallery"
import { fakeGallery, type FakeGallery } from "./fake-gallery"
import { sampleExtension, vsix } from "./zip-writer"

let gallery: FakeGallery | null = null
afterEach(() => {
  gallery?.stop()
  gallery = null
})

describe("Open VSX gallery", () => {
  test("search lists name, publisher, version and downloads", async () => {
    gallery = fakeGallery([
      { namespace: "acme", name: "hello", version: "2.0.0", description: "Says hello", downloads: 1234, vsix: new Uint8Array() },
      { namespace: "acme", name: "other", version: "1.0.0", vsix: new Uint8Array() },
    ])
    const results = await new Gallery(gallery.url).search("hello", 10)
    expect(results).toEqual([
      { namespace: "acme", name: "hello", version: "2.0.0", displayName: "hello display", description: "Says hello", downloadCount: 1234 },
    ])
    expect(gallery.requests).toEqual(["/api/-/search?query=hello&size=10"])
  })

  test("download fetches the latest version's VSIX", async () => {
    const bytes = vsix(sampleExtension({ publisher: "acme", name: "hello", version: "2.0.0" }))
    gallery = fakeGallery([{ namespace: "acme", name: "hello", version: "2.0.0", vsix: bytes }])
    const got = await new Gallery(gallery.url + "/").downloadLatest("acme", "hello")
    expect(got.version).toBe("2.0.0")
    expect(got.bytes).toEqual(bytes)
    expect(gallery.requests).toEqual(["/api/acme/hello", "/api/acme/hello/2.0.0/file/acme.hello-2.0.0.vsix"])
  })

  test("a missing extension or a bad URL is an error that names it", async () => {
    gallery = fakeGallery([])
    await expect(new Gallery(gallery.url).downloadLatest("acme", "nope")).rejects.toThrow("acme.nope: the gallery answered 404")
    await expect(new Gallery("file:///etc").search("x", 1)).rejects.toThrow("The gallery URL must start with http:// or https://")
  })

  test("metadata with a namespace, name or version that is no plain id is refused", async () => {
    const files = sampleExtension({ publisher: "acme", name: "hello" })
    gallery = fakeGallery([{ namespace: "acme", name: "hello", version: "1/../../x", vsix: vsix(files) }])
    await expect(new Gallery(gallery.url).downloadLatest("acme", "hello")).rejects.toThrow("version")
    await expect(new Gallery(gallery.url).downloadLatest("../acme", "hello")).rejects.toThrow("namespace")
    await expect(new Gallery(gallery.url).downloadLatest("acme", "a/b")).rejects.toThrow("name")
    // Bad ids never reach the server; the bad version stops before the download.
    expect(gallery.requests).toEqual(["/api/acme/hello"])
  })

  test("search drops results whose ids are not plain", async () => {
    gallery = fakeGallery([
      { namespace: "acme", name: "hello", version: "1.0.0", vsix: new Uint8Array() },
      { namespace: "acme", name: "he/llo", version: "1.0.0", vsix: new Uint8Array() },
    ])
    expect((await new Gallery(gallery.url).search("he", 10)).map((e) => e.name)).toEqual(["hello"])
  })

  test("an https gallery downloads over https only", async () => {
    // The download URL the fake gives is http: an https gallery must refuse it.
    const files = sampleExtension({ publisher: "acme", name: "hello" })
    gallery = fakeGallery([{ namespace: "acme", name: "hello", version: "1.0.0", vsix: vsix(files) }])
    const viaHttps = new Gallery("https://gallery.invalid/api", { fetch: (url) => fetch(String(url).replace("https://gallery.invalid/api", gallery!.url)) })
    await expect(viaHttps.downloadLatest("acme", "hello")).rejects.toThrow("https")
    // An http gallery the user set may download over http.
    expect((await new Gallery(gallery.url).downloadLatest("acme", "hello")).bytes.length).toBeGreaterThan(0)
  })
})

