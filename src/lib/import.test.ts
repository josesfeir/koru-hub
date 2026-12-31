// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { coursesFromCircle, coursesFromRows, decodeCsv, htmlToMarkdown, importLimits, membersFrom, parseCsv } from "./import";

describe("parseCsv", () => {
  it("reads commas, semicolons and tabs", () => {
    const expected = [["Nombre", "Correo"], ["Ana", "ana@a.cl"]];
    for (const separator of [",", ";", "\t"]) {
      expect(parseCsv(`\uFEFFNombre${separator}Correo\r\nAna${separator}ana@a.cl\r\n\r\n`)).toEqual(expected);
    }
  });

  it("keeps separators, quotes and line breaks inside quoted cells", () => {
    expect(parseCsv('a,b\n"uno, dos","dice ""hola""\nadiós"')).toEqual([["a", "b"], ["uno, dos", 'dice "hola"\nadiós']]);
  });

  it("rejects an unclosed quote instead of swallowing the file", () => {
    expect(() => parseCsv('a,b\n"uno,dos\ntres,cuatro')).toThrow();
  });

  it("falls back to Windows-1252 for files saved by Excel", () => {
    expect(decodeCsv(new Uint8Array([0x4a, 0x6f, 0x73, 0xe9]).buffer)).toBe("José");
    expect(decodeCsv(new Uint8Array([0x4a, 0x6f, 0x73, 0xc3, 0xa9]).buffer)).toBe("José");
  });
});

describe("membersFrom", () => {
  it("normalizes emails and reports missing, invalid and repeated ones", () => {
    const { members, issues } = membersFrom([
      { email: " Ana@A.cl ", name: "Ana" },
      { email: "ana@a.cl", name: "Ana otra vez" },
      { email: "", name: "Sin correo" },
      { email: "no-es-correo", name: "" },
    ]);
    expect(members).toEqual([{ email: "ana@a.cl", name: "Ana" }]);
    expect(issues.map((issue) => issue.item)).toEqual(["ana@a.cl", "Sin correo", "no-es-correo"]);
  });

  it("caps how many people fit in one import", () => {
    const people = Array.from({ length: importLimits.members + 1 }, (_, i) => ({ email: `p${i}@a.cl`, name: "" }));
    const { members, issues } = membersFrom(people);
    expect(members).toHaveLength(importLimits.members);
    expect(issues).toHaveLength(1);
  });
});

describe("coursesFromRows", () => {
  const row = { course: "Curso A", module: "Uno", lesson: "Intro", body: "Hola", video: "" };

  it("groups lessons by course and module in order", () => {
    const { courses } = coursesFromRows([
      row,
      { ...row, course: "Curso B", module: "" },
      { ...row, lesson: "Segunda", video: "https://youtu.be/dQw4w9WgXcQ" },
    ]);
    expect(courses.map((course) => course.title)).toEqual(["Curso A", "Curso B"]);
    expect(courses[0].modules).toHaveLength(1);
    expect(courses[0].modules[0].lessons.map((lesson) => lesson.title)).toEqual(["Intro", "Segunda"]);
    expect(courses[1].modules[0].title).toBe("Módulo 1");
  });

  it("reports what it drops", () => {
    const { courses, issues } = coursesFromRows([
      { ...row, course: "" },
      { ...row, lesson: "" },
      { ...row, lesson: "Larga", body: "x".repeat(importLimits.body + 1) },
      { ...row, lesson: "Video raro", video: "javascript:alert(1)" },
    ]);
    expect(courses).toHaveLength(1);
    expect(courses[0].modules[0].lessons).toEqual([{ title: "Video raro", body: "Hola", videoUrl: null, published: true }]);
    expect(issues).toHaveLength(4);
  });
});

describe("coursesFromCircle", () => {
  it("maps course spaces, sections and lessons without losing loose lessons", () => {
    const lesson = { status: "published", sectionId: 10, spaceId: 1, html: "<p>Hola</p>", hasMedia: false };
    const { courses, issues } = coursesFromCircle({
      spaces: [{ id: 1, name: "Curso", coverUrl: "http://sin-https.test/a.png" }, { id: 2, name: "Vacío", coverUrl: null }],
      sections: [{ id: 10, name: "Sección", spaceId: 1 }],
      lessons: [
        { ...lesson, name: "Una" },
        { ...lesson, name: "Dos", status: "draft", hasMedia: true },
        { ...lesson, name: "Suelta", sectionId: 99 },
      ],
    });
    expect(courses[0].coverUrl).toBeNull();
    expect(courses[0].modules.map((section) => section.lessons.map((item) => [item.title, item.published]))).toEqual([
      [["Una", true], ["Dos", false]],
      [["Suelta", true]],
    ]);
    expect(courses[1].modules).toEqual([{ title: "Módulo 1", lessons: [] }]);
    expect(issues).toHaveLength(1);
  });
});

describe("htmlToMarkdown", () => {
  it("converts common formatting", () => {
    const { body } = htmlToMarkdown(
      '<h2>Título</h2><p>Un <strong>texto</strong> y <a href="https://a.cl/x">enlace</a></p><ul><li><p>uno</p></li><li>dos<ul><li>tres</li></ul></li></ul>',
    );
    expect(body).toBe("## Título\n\nUn **texto** y [enlace](<https://a.cl/x>)\n\n- uno\n- dos\n  - tres");
  });

  it("drops scripts and unsafe links, and escapes Markdown in plain text", () => {
    const { body } = htmlToMarkdown('<script>alert(1)</script><p>2 * 3 <a href="javascript:alert(1)">clic</a></p>');
    expect(body).toBe("2 \\* 3 clic");
  });

  it("uses the first playable video and keeps the rest as links", () => {
    const { body, videoUrl } = htmlToMarkdown(
      '<iframe src="https://player.vimeo.com/video/123456"></iframe><iframe src="https://otro.test/v"></iframe>',
    );
    expect(videoUrl).toBe("https://vimeo.com/123456");
    expect(body).toBe("[Video](<https://otro.test/v>)");
  });
});
