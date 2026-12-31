import { videoEmbedUrl } from "./video";

export const importLimits = {
  fileBytes: 5_000_000,
  members: 2000,
  membersPerCall: 20,
  courses: 100,
  modules: 100,
  lessons: 500,
  title: 120,
  body: 50_000,
  /** Por debajo del máximo de 1 MB que Next acepta en una server action. */
  courseBytes: 900_000,
} as const;

export type ImportMember = { email: string; name: string };
export type ImportLesson = { title: string; body: string; videoUrl: string | null; published: boolean };
export type ImportCourse = {
  title: string;
  coverUrl: string | null;
  modules: { title: string; lessons: ImportLesson[] }[];
};
export type ImportIssue = { item: string; reason: string };

export type CircleCourses = {
  spaces: { id: number; name: string; coverUrl: string | null }[];
  sections: { id: number; name: string; spaceId: number }[];
  lessons: {
    name: string;
    status: string;
    sectionId: number | null;
    spaceId: number;
    html: string;
    hasMedia: boolean;
  }[];
};

/** Excel en español guarda muchos CSV en Windows-1252: leerlos como UTF-8 rompería las tildes. */
export function decodeCsv(bytes: ArrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Lee CSV con coma, punto y coma o tabulador, comillas y saltos de línea dentro de una celda. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const firstLine = text.replace(/"[^"]*"/g, "").split(/\r?\n/, 1)[0];
  const separator = [",", ";", "\t"].reduce((best, candidate) =>
    firstLine.split(candidate).length > firstLine.split(best).length ? candidate : best,
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (char === separator) {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n") endRow();
    else cell += char;
  }
  if (quoted) throw new Error("El archivo tiene comillas sin cerrar.");
  endRow();
  return rows;
}

export function membersFrom(people: ImportMember[]) {
  const members = new Map<string, ImportMember>();
  const issues: ImportIssue[] = [];
  people.forEach((person, index) => {
    const email = person.email.trim().toLowerCase();
    const item = email || person.name || `Persona ${index + 1}`;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      issues.push({ item, reason: email ? "El correo no es válido." : "No tiene correo." });
    } else if (members.has(email)) {
      issues.push({ item, reason: "Está repetido." });
    } else if (members.size >= importLimits.members) {
      issues.push({ item, reason: `Supera el máximo de ${importLimits.members} personas por importación.` });
    } else {
      members.set(email, { email, name: person.name.trim().slice(0, 200) });
    }
  });
  return { members: [...members.values()], issues };
}

function httpsUrl(value: string) {
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** Aplica los mismos límites que el editor de cursos y avisa de cada recorte u omisión. */
function normalizeCourses(raw: ImportCourse[]) {
  const issues: ImportIssue[] = [];
  const title = (value: string, min: number, item: string) => {
    const clean = value.trim().replace(/\s+/g, " ");
    if (clean.length > importLimits.title) {
      issues.push({ item, reason: `El título se recorta a ${importLimits.title} caracteres.` });
    }
    return clean.length < min ? null : clean.slice(0, importLimits.title).trim();
  };
  const courses = raw.flatMap((course) => {
    const courseTitle = title(course.title, 3, course.title);
    if (!courseTitle) {
      issues.push({ item: course.title || "Curso sin título", reason: "El título necesita al menos 3 caracteres." });
      return [];
    }
    const modules = course.modules.map((section, index) => ({
      title: title(section.title, 2, `${courseTitle} / ${section.title}`) ?? `Módulo ${index + 1}`,
      lessons: section.lessons.flatMap((lesson) => {
        const item = `${courseTitle} / ${lesson.title || "Lección sin título"}`;
        const lessonTitle = title(lesson.title, 2, item);
        if (!lessonTitle) {
          issues.push({ item, reason: "Lección omitida: el título necesita al menos 2 caracteres." });
          return [];
        }
        if (lesson.body.length > importLimits.body) {
          issues.push({ item, reason: `Lección omitida: supera ${importLimits.body} caracteres.` });
          return [];
        }
        const videoUrl = lesson.videoUrl ? httpsUrl(lesson.videoUrl) : null;
        if (lesson.videoUrl && !videoUrl) {
          issues.push({ item, reason: "El video no se importa: la URL debe empezar con https://" });
        }
        return [{ ...lesson, title: lessonTitle, videoUrl }];
      }),
    }));
    const lessonCount = modules.reduce((total, section) => total + section.lessons.length, 0);
    if (modules.length > importLimits.modules || lessonCount > importLimits.lessons) {
      issues.push({
        item: courseTitle,
        reason: `Curso omitido: el máximo es ${importLimits.modules} módulos y ${importLimits.lessons} lecciones.`,
      });
      return [];
    }
    return [
      {
        title: courseTitle,
        coverUrl: course.coverUrl ? httpsUrl(course.coverUrl) : null,
        modules: modules.length ? modules : [{ title: "Módulo 1", lessons: [] }],
      },
    ];
  });
  for (const extra of courses.splice(importLimits.courses)) {
    issues.push({ item: extra.title, reason: `Supera el máximo de ${importLimits.courses} cursos por importación.` });
  }
  return { courses, issues };
}

export type CourseRow = { course: string; module: string; lesson: string; body: string; video: string };

/** Una fila por lección. Las filas con el mismo curso y módulo se agrupan en orden de aparición. */
export function coursesFromRows(rows: CourseRow[]) {
  const courses = new Map<string, Map<string, ImportLesson[]>>();
  for (const row of rows) {
    const modules = courses.get(row.course) ?? new Map<string, ImportLesson[]>();
    courses.set(row.course, modules);
    const moduleTitle = row.module || "Módulo 1";
    const lessons = modules.get(moduleTitle) ?? [];
    modules.set(moduleTitle, lessons);
    if (row.lesson || row.body || row.video) {
      lessons.push({ title: row.lesson, body: row.body, videoUrl: row.video || null, published: true });
    }
  }
  return normalizeCourses(
    [...courses].map(([title, modules]) => ({
      title,
      coverUrl: null,
      modules: [...modules].map(([moduleTitle, lessons]) => ({ title: moduleTitle, lessons })),
    })),
  );
}

export function coursesFromCircle(data: CircleCourses) {
  const mediaIssues: ImportIssue[] = [];
  const raw = data.spaces.map((space) => {
    const lessons = data.lessons.filter((lesson) => lesson.spaceId === space.id);
    const convert = (list: typeof lessons) =>
      list.map((lesson) => {
        if (lesson.hasMedia) {
          mediaIssues.push({
            item: `${space.name} / ${lesson.name}`,
            reason: "Tiene un video o archivo destacado en Circle: agrégalo a mano.",
          });
        }
        return { title: lesson.name, ...htmlToMarkdown(lesson.html), published: lesson.status === "published" };
      });
    const sections = data.sections.filter((section) => section.spaceId === space.id);
    const known = new Set(sections.map((section) => section.id));
    const loose = lessons.filter((lesson) => lesson.sectionId === null || !known.has(lesson.sectionId));
    return {
      title: space.name,
      coverUrl: space.coverUrl,
      modules: [
        ...sections.map((section) => ({
          title: section.name,
          lessons: convert(lessons.filter((lesson) => lesson.sectionId === section.id)),
        })),
        ...(loose.length ? [{ title: "Otras lecciones", lessons: convert(loose) }] : []),
      ],
    };
  });
  const { courses, issues } = normalizeCourses(raw);
  return { courses, issues: [...issues, ...mediaIssues] };
}

/** Solo en el navegador: DOMParser no ejecuta scripts ni carga recursos del HTML que lee. */
export function htmlToMarkdown(html: string): { body: string; videoUrl: string | null } {
  let videoUrl: string | null = null;
  const link = (label: string, href: string | null) => {
    const url = href && httpsUrl(href);
    return url ? `[${label.trim() || url}](<${url.replace(/[<>\s]/g, encodeURIComponent)}>)` : label;
  };
  const mark = (text: string, sign: string) =>
    text.trim() ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, `$1${sign}$2${sign}$3`) : text;

  const children = (node: Node): string => [...node.childNodes].map(render).join("");
  const render = (node: Node): string => {
    if (node.nodeType === 3) {
      return (node.textContent ?? "").replace(/\s+/g, " ").replace(/[\\`*[\]]/g, "\\$&");
    }
    if (node.nodeType !== 1) return "";
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (["script", "style", "template", "head"].includes(tag)) return "";
    if (tag === "br") return "  \n";
    if (tag === "hr") return "\n\n---\n\n";
    if (tag === "img") return link(element.getAttribute("alt") || "Imagen", element.getAttribute("src"));
    if (tag === "iframe" || tag === "video") {
      const src = (element.getAttribute("src") ?? "")
        .replace(/^\/\//, "https://")
        .replace(/^https:\/\/player\.vimeo\.com\/video\//, "https://vimeo.com/")
        .replace("youtube-nocookie.com", "youtube.com");
      if (!videoUrl && videoEmbedUrl(src)) {
        videoUrl = src;
        return "";
      }
      return httpsUrl(src) ? `\n\n${link("Video", src)}\n\n` : "";
    }
    if (tag === "pre") {
      const code = element.textContent ?? "";
      const fence = "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((match) => match[0].length + 1)));
      return `\n\n${fence}\n${code.trimEnd()}\n${fence}\n\n`;
    }
    if (tag === "ul" || tag === "ol") {
      const items = [...element.children].filter((child) => child.tagName === "LI");
      const lines = items.map((item, index) => {
        const bullet = tag === "ol" ? `${index + 1}. ` : "- ";
        const content = children(item).trim().replace(/\n{2,}/g, "\n");
        return bullet + content.replace(/\n/g, `\n${" ".repeat(bullet.length)}`);
      });
      return `\n\n${lines.join("\n")}\n\n`;
    }
    const inner = children(element);
    if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${inner.trim()}\n\n`;
    if (tag === "a") return link(inner, element.getAttribute("href"));
    if (tag === "strong" || tag === "b") return mark(inner, "**");
    if (tag === "em" || tag === "i") return mark(inner, "*");
    if (tag === "blockquote") return `\n\n${inner.trim().replace(/^/gm, "> ")}\n\n`;
    if (["p", "div", "section", "figure", "table", "tr"].includes(tag)) return `\n\n${inner.trim()}\n\n`;
    if (tag === "td" || tag === "th") return `${inner.trim()} `;
    return inner;
  };

  const body = children(new DOMParser().parseFromString(html, "text/html").body)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { body, videoUrl };
}
