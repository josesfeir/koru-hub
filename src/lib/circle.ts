import { z } from "zod";

import { UserError } from "./action";
import type { CircleCourses, ImportMember } from "./import";

// Admin API v2: https://api.circle.so/apis/admin-api
const BASE = "https://app.circle.so/api/admin/v2";

const errors: Record<number, string> = {
  401: "Circle no aceptó la clave. Crea una de tipo Admin V2 y vuelve a pegarla.",
  403: "Esa clave de Circle no tiene permiso para leer estos datos.",
  429: "Circle pidió esperar por exceso de consultas. Inténtalo de nuevo en unos minutos.",
};

async function list<T extends z.ZodType>(token: string, path: string, record: T, maxPages: number, perPage = 100) {
  const page = z.object({ has_next_page: z.boolean(), records: z.array(record) });
  const records: z.infer<T>[] = [];
  for (let number = 1; number <= maxPages; number += 1) {
    const url = new URL(`${BASE}/${path}`);
    url.searchParams.set("page", String(number));
    url.searchParams.set("per_page", String(perPage));
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new UserError("No pudimos conectar con Circle. Inténtalo de nuevo.");
    }
    if (!response.ok) throw new UserError(errors[response.status] ?? `Circle respondió con un error (${response.status}).`);
    const parsed = page.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new UserError("Circle respondió con un formato que no reconocemos. No se importó nada.");
    records.push(...parsed.data.records);
    if (!parsed.data.has_next_page) return records;
  }
  throw new UserError("Tu comunidad de Circle supera el tamaño que podemos traer de una vez. No se importó nada.");
}

export async function circleCourses(token: string): Promise<CircleCourses> {
  const [spaces, sections, lessons] = await Promise.all([
    list(
      token,
      "spaces?space_type=course",
      z.object({ id: z.number(), name: z.string(), cover_image_url: z.string().nullish() }),
      5,
      60,
    ),
    list(token, "course_sections", z.object({ id: z.number(), name: z.string(), space_id: z.number() }), 20),
    list(
      token,
      "course_lessons",
      z.object({
        name: z.string(),
        status: z.string(),
        section_id: z.number().nullish(),
        space_id: z.number(),
        body_html: z.string().nullish(),
        featured_media: z.unknown(),
      }),
      20,
    ),
  ]);
  const data = {
    spaces: spaces.map((space) => ({ id: space.id, name: space.name, coverUrl: space.cover_image_url ?? null })),
    sections: sections.map((section) => ({ id: section.id, name: section.name, spaceId: section.space_id })),
    lessons: lessons.map((lesson) => ({
      name: lesson.name,
      status: lesson.status,
      sectionId: lesson.section_id ?? null,
      spaceId: lesson.space_id,
      html: lesson.body_html ?? "",
      hasMedia: Boolean(lesson.featured_media),
    })),
  };
  // Vercel corta las respuestas de más de 4,5 MB con un error que la persona no entendería.
  if (Buffer.byteLength(JSON.stringify(data)) > 4_000_000) {
    throw new UserError("Tus cursos de Circle suman más de 4 MB de texto y no se pueden traer de una vez.");
  }
  return data;
}

export async function circleMembers(token: string): Promise<ImportMember[]> {
  const members = await list(
    token,
    "community_members?include_profile_fields=false",
    z.object({ email: z.string().nullish(), name: z.string().nullish() }),
    20,
  );
  return members.map((member) => ({ email: member.email ?? "", name: member.name ?? "" }));
}
