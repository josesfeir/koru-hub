import type { Metadata } from "next";
import Link from "next/link";

import { Importer } from "@/src/components/importer";
import { PageHeading } from "@/src/components/ui";
import { requirePagePermission } from "@/src/lib/auth/guards";

export const metadata: Metadata = { title: "Importar" };

// Leer una comunidad grande de Circle o mandar un lote de correos puede tardar.
export const maxDuration = 60;

const platforms = [
  {
    id: "skool",
    name: "Skool",
    steps: [
      "Usuarios: en tu grupo de Skool abre Members, pulsa Export y sube aquí el CSV. Si alguna persona viene sin correo, aparecerá en la lista de problemas.",
      "Cursos: Skool no documenta una exportación del Classroom. Descarga la plantilla, copia tus lecciones y enlaces de video, y súbela.",
    ],
    missing: "No se importan publicaciones, comentarios, puntos, niveles, progreso, pagos ni archivos adjuntos.",
  },
  {
    id: "circle",
    name: "Circle",
    steps: [
      "En Circle abre Settings → Developers → API tokens, crea una clave de tipo Admin V2 y pégala abajo.",
      "Pulsa Traer cursos o Traer usuarios. Verás una vista previa antes de importar.",
      "Si prefieres no usar la clave, los usuarios también entran por CSV: Audience → More → Export CSV. Circle lo manda a tu correo.",
    ],
    missing:
      "No se importan cuestionarios, videos destacados, archivos, progreso, etiquetas, publicaciones ni pagos. Las imágenes quedan como enlaces a Circle, y conviene revisar el orden de las lecciones.",
  },
  {
    id: "kunfupay",
    name: "Kunfupay",
    steps: [
      "Usuarios: sube un CSV que tenga una columna con el correo. Kunfupay no publica cómo exportarlo: si no lo ves en tu panel, pídelo a su soporte.",
      "Cursos: Kunfupay no publica una exportación de Classroom. Descarga la plantilla, copia tus lecciones y enlaces de video, y súbela.",
    ],
    missing: "No se importan cuestionarios, publicaciones, eventos, puntos, progreso, pagos ni archivos adjuntos.",
  },
];

export default async function ImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ from?: string }>;
}) {
  const { slug } = await params;
  const { from } = await searchParams;
  const { community } = await requirePagePermission(slug, "members.invite");
  const platform = platforms.find((item) => item.id === from) ?? platforms[0];

  return (
    <>
      <PageHeading title="Importar" description="Trae tus cursos y usuarios desde otra plataforma." />
      <nav className="tabs" aria-label="Plataforma de origen">
        {platforms.map((item) => (
          <Link
            key={item.id}
            href={`/community/${slug}/admin/import?from=${item.id}`}
            aria-current={item.id === platform.id ? "page" : undefined}
          >
            {item.name}
          </Link>
        ))}
      </nav>
      <section className="panel stack stack--tight" style={{ marginBottom: 16 }}>
        <h2>Cómo traer tus datos de {platform.name}</h2>
        <ul style={{ margin: 0, paddingLeft: 20, listStyle: "disc" }}>
          {platform.steps.map((step) => <li key={step}>{step}</li>)}
        </ul>
        <p className="small muted">{platform.missing}</p>
        {community.joinPolicy === "PAID" && (
          <p className="notice notice--info">
            Tu comunidad es de pago: quien acepte la invitación necesitará además un plan activo para entrar.
          </p>
        )}
      </section>
      <Importer key={platform.id} slug={slug} fromCircle={platform.id === "circle"} />
    </>
  );
}
