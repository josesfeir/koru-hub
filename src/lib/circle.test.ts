import { afterEach, describe, expect, it, vi } from "vitest";

import { circleCourses, circleMembers } from "./circle";

const reply = (records: unknown[], more = false) => Response.json({ page: 1, has_next_page: more, records });

afterEach(() => vi.unstubAllGlobals());

describe("Circle Admin API", () => {
  it("walks every page and keeps only email and name", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply([{ email: "a@a.cl", name: "Ana", headline: "x" }], true))
      .mockResolvedValueOnce(reply([{ email: "b@a.cl", name: null }]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await circleMembers("clave-de-prueba")).toEqual([
      { email: "a@a.cl", name: "Ana" },
      { email: "b@a.cl", name: "" },
    ]);
    const url = new URL(String(fetchMock.mock.calls[1][0]));
    expect(url.origin + url.pathname).toBe("https://app.circle.so/api/admin/v2/community_members");
    expect(url.searchParams.get("page")).toBe("2");
  });

  it("reads course spaces, sections and lessons", async () => {
    vi.stubGlobal("fetch", async (input: URL) => {
      if (input.pathname.endsWith("/spaces")) {
        expect(input.searchParams.get("space_type")).toBe("course");
        return reply([{ id: 1, name: "Curso", cover_image_url: null }]);
      }
      if (input.pathname.endsWith("/course_sections")) return reply([{ id: 10, name: "Sección", space_id: 1 }]);
      return reply([{ name: "Una", status: "published", section_id: 10, space_id: 1, body_html: "<p>Hola</p>", featured_media: null }]);
    });
    const data = await circleCourses("clave-de-prueba");
    expect(data.lessons).toEqual([
      { name: "Una", status: "published", sectionId: 10, spaceId: 1, html: "<p>Hola</p>", hasMedia: false },
    ]);
  });

  it("explains a rejected key and an unknown format", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    await expect(circleMembers("clave-de-prueba")).rejects.toThrow("Admin V2");
    vi.stubGlobal("fetch", async () => Response.json({ otra: "cosa" }));
    await expect(circleMembers("clave-de-prueba")).rejects.toThrow("formato");
  });
});
