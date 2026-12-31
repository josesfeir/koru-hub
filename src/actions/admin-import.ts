"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { run, UserError } from "@/src/lib/action";
import { requirePermission } from "@/src/lib/auth/guards";
import { brandForCommunity } from "@/src/lib/brand";
import { circleCourses, circleMembers } from "@/src/lib/circle";
import { audit } from "@/src/lib/community";
import { prisma } from "@/src/lib/db";
import { slugify } from "@/src/lib/format";
import { importLimits, type ImportCourse, type ImportMember } from "@/src/lib/import";
import { createInvitation } from "@/src/lib/invitations";
import { rateLimit } from "@/src/lib/rate-limit";
import { optionalHttpsUrl } from "@/src/lib/validation";

type Outcome = { status: "imported" | "skipped" | "error"; detail?: string };
export type MemberOutcome = Outcome & { email: string; link?: string };

/** `run` con datos de vuelta: mismos mensajes de error que el resto del panel. */
async function runWith<T>(fn: () => Promise<T>): Promise<{ data?: T; error?: string }> {
  let data: T | undefined;
  const state = await run(async () => {
    data = await fn();
  });
  return state?.ok ? { data } : { error: state?.error };
}

const tokenSchema = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]{8,500}$/, "Pega la clave de API de Circle completa.");

export async function loadCircleCourses(slug: string, token: string) {
  return runWith(async () => {
    const { community } = await requirePermission(z.string().parse(slug), "content.manage_courses");
    const key = tokenSchema.parse(token);
    await rateLimit(`import-circle:${community.id}`, 20, 3600);
    return circleCourses(key);
  });
}

export async function loadCircleMembers(slug: string, token: string) {
  return runWith(async () => {
    const { community } = await requirePermission(z.string().parse(slug), "members.invite");
    const key = tokenSchema.parse(token);
    await rateLimit(`import-circle:${community.id}`, 20, 3600);
    return circleMembers(key);
  });
}

/** Personas que no se tocan: ya están (o estuvieron) en la comunidad, o tienen una invitación vigente. */
async function knownEmails(communityId: string, emails: string[]) {
  const [members, invitations] = await Promise.all([
    prisma.communityMember.findMany({
      where: { communityId, user: { email: { in: emails } } },
      select: { status: true, user: { select: { email: true } } },
    }),
    prisma.invitation.findMany({
      where: { communityId, email: { in: emails }, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { email: true },
    }),
  ]);
  return new Map<string, string>([
    ...invitations.map(({ email }) => [email, "Ya tiene una invitación vigente."] as const),
    ...members.map(
      ({ status, user }) =>
        [user.email, status === "ACTIVE" ? "Ya es miembro." : "Ya tiene un registro en la comunidad: revísalo en Miembros."] as const,
    ),
  ]);
}

export async function checkMembers(slug: string, emails: string[]) {
  return runWith(async () => {
    const { community } = await requirePermission(z.string().parse(slug), "members.invite");
    const list = z.array(z.string().max(320)).max(importLimits.members).parse(emails);
    return Object.fromEntries(await knownEmails(community.id, list));
  });
}

export async function checkCourses(slug: string, titles: string[]) {
  return runWith(async () => {
    const { community } = await requirePermission(z.string().parse(slug), "content.manage_courses");
    const list = z.array(z.string().max(importLimits.title)).max(importLimits.courses).parse(titles);
    const courses = await prisma.course.findMany({
      where: { communityId: community.id, slug: { in: list.map(slugify) } },
      select: { slug: true },
    });
    const taken = new Set(courses.map((course) => course.slug));
    return list.filter((title) => taken.has(slugify(title)));
  });
}

/** Crea invitaciones de Estudiante. Nunca crea cuentas: cada persona pone su contraseña al aceptar. */
export async function importMembers(slug: string, people: ImportMember[], sendEmails: boolean) {
  return runWith(async () => {
    const { community, user } = await requirePermission(z.string().parse(slug), "members.invite");
    const list = z
      .array(z.object({ email: z.string().max(320) }))
      .min(1)
      .max(importLimits.membersPerCall)
      .parse(people);
    const notify = z.boolean().parse(sendEmails);
    await rateLimit(`import-members:${community.id}`, 200, 3600);

    const emails = list.map((person) => person.email.trim().toLowerCase());
    const known = await knownEmails(community.id, emails);
    const outcomes: MemberOutcome[] = [];
    for (const email of new Set(emails)) {
      const reason = known.get(email);
      if (!z.email().safeParse(email).success) {
        outcomes.push({ email, status: "error", detail: "El correo no es válido." });
      } else if (reason) {
        outcomes.push({ email, status: "skipped", detail: reason });
      } else {
        try {
          const { link, sent } = await createInvitation({
            community,
            email,
            role: "MEMBER",
            invitedBy: user,
            brandName: brandForCommunity(community).name,
            notify,
          });
          outcomes.push({
            email,
            status: "imported",
            link,
            detail: notify && !sent ? "El correo no salió: comparte su enlace." : undefined,
          });
        } catch (error) {
          console.error(error);
          outcomes.push({ email, status: "error", detail: "No pudimos crear la invitación." });
        }
      }
    }
    revalidatePath(`/community/${slug}`, "layout");
    return outcomes;
  });
}

const courseSchema = z.object({
  title: z.string().trim().min(3).max(importLimits.title),
  coverUrl: optionalHttpsUrl.nullable(),
  modules: z
    .array(
      z.object({
        title: z.string().trim().min(2).max(importLimits.title),
        lessons: z.array(
          z.object({
            title: z.string().trim().min(2).max(importLimits.title),
            body: z.string().max(importLimits.body),
            videoUrl: optionalHttpsUrl.nullable(),
            published: z.boolean(),
          }),
        ),
      }),
    )
    .min(1)
    .max(importLimits.modules)
    .refine((modules) => modules.reduce((total, item) => total + item.lessons.length, 0) <= importLimits.lessons, {
      message: "El curso tiene demasiadas lecciones.",
    }),
});

const alreadyThere: Outcome = { status: "skipped", detail: "Ya existe un curso con ese nombre: no se modificó." };

/** Un curso entero o nada. Entra como borrador, y la dirección del curso evita repetirlo. */
export async function importCourse(slug: string, input: ImportCourse) {
  return runWith(async (): Promise<Outcome> => {
    const { community, user } = await requirePermission(z.string().parse(slug), "content.manage_courses");
    const course = courseSchema.parse(input);
    await rateLimit(`import-courses:${community.id}`, 200, 3600);
    // shortcut: dos títulos iguales en sus primeros 60 caracteres cuentan como el mismo curso;
    // si estorba, guardar el identificador de origen en Course.
    const courseSlug = slugify(course.title);
    if (!courseSlug) throw new UserError("El título del curso necesita letras o números.");
    const existing = await prisma.course.findFirst({ where: { communityId: community.id, slug: courseSlug } });
    if (existing) return alreadyThere;

    const usedSlugs = new Set<string>();
    const lessonSlug = (title: string) => {
      const base = slugify(title) || "contenido";
      let value = base;
      for (let i = 2; usedSlugs.has(value); i += 1) value = `${base}-${i}`;
      usedSlugs.add(value);
      return value;
    };

    try {
      await prisma.$transaction(
        async (tx) => {
          const created = await tx.course.create({
            data: {
              communityId: community.id,
              title: course.title,
              slug: courseSlug,
              coverUrl: course.coverUrl,
              position: await tx.course.count({ where: { communityId: community.id } }),
            },
          });
          for (const [position, section] of course.modules.entries()) {
            const { id: moduleId } = await tx.courseModule.create({
              data: { courseId: created.id, title: section.title, position },
            });
            await tx.lesson.createMany({
              data: section.lessons.map((lesson, index) => ({
                ...lesson,
                courseId: created.id,
                moduleId,
                slug: lessonSlug(lesson.title),
                position: index,
              })),
            });
          }
          await audit(tx, {
            communityId: community.id,
            actorId: user.id,
            action: "course.imported",
            targetType: "Course",
            targetId: created.id,
          });
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      // Otra importación simultánea creó el mismo curso primero.
      if ((error as { code?: string }).code === "P2002") return alreadyThere;
      throw error;
    }
    revalidatePath(`/community/${slug}`, "layout");
    return { status: "imported" };
  });
}
