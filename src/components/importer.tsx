"use client";

import { useId, useState, type ReactNode } from "react";

import {
  checkCourses,
  checkMembers,
  importCourse,
  importMembers,
  loadCircleCourses,
  loadCircleMembers,
  type MemberOutcome,
} from "@/src/actions/admin-import";
import { Field } from "@/src/components/ui";
import { csvRow } from "@/src/lib/grading/csv";
import {
  coursesFromCircle,
  coursesFromRows,
  decodeCsv,
  importLimits,
  membersFrom,
  parseCsv,
  type ImportCourse,
  type ImportIssue,
  type ImportMember,
} from "@/src/lib/import";

type Column<K extends string> = { key: K; label: string; required?: boolean; guess: RegExp };
type Report = { imported: number; skipped: ImportIssue[]; errors: ImportIssue[]; notes?: ImportIssue[] };

const PREVIEW_ROWS = 50;
const offline = "Se cortó la conexión. Puedes repetir la importación: lo que ya entró no se duplica.";

const memberColumns: Column<"email" | "name" | "lastName">[] = [
  { key: "email", label: "Correo", required: true, guess: /e-?mail|correo/i },
  { key: "name", label: "Nombre", guess: /^(first.?name|nombres?|name|full.?name)$/i },
  { key: "lastName", label: "Apellido", guess: /^(last.?name|apellidos?|surname)$/i },
];

const courseColumns: Column<"course" | "module" | "lesson" | "body" | "video">[] = [
  { key: "course", label: "Curso", required: true, guess: /^(curso|course)/i },
  { key: "module", label: "Módulo", guess: /^(m[oó]dulo|module|secci[oó]n|section)/i },
  { key: "lesson", label: "Lección", required: true, guess: /^(lecci[oó]n|lesson)/i },
  { key: "body", label: "Contenido", guess: /^(contenido|content|body|texto)/i },
  { key: "video", label: "Video", guess: /video/i },
];

const template = [
  ["curso", "modulo", "leccion", "contenido", "video"],
  ["Nombre del curso", "Módulo 1", "Primera lección", "Texto de la lección", "https://www.youtube.com/watch?v=ID"],
  ["Nombre del curso", "Módulo 1", "Segunda lección", "Texto de la lección", ""],
];

function saveCsv(name: string, rows: string[][]) {
  // La marca inicial hace que Excel lea bien las tildes.
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map(csvRow).join("\r\n")], { type: "text/csv" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Lee el archivo y deja que quien importa confirme qué es cada columna. */
function CsvSource<K extends string>({
  columns,
  busy,
  onRows,
}: {
  columns: Column<K>[];
  busy: boolean;
  onRows: (rows: Record<K, string>[]) => void;
}) {
  const [table, setTable] = useState<string[][] | null>(null);
  const [picked, setPicked] = useState<Partial<Record<K, number>>>({});
  const [error, setError] = useState("");

  async function read(file: File | undefined) {
    setTable(null);
    setError("");
    if (!file) return;
    if (file.size > importLimits.fileBytes) return setError("El archivo supera los 5 MB. Divídelo en partes.");
    try {
      const bytes = await file.arrayBuffer();
      // Los .xlsx son archivos ZIP y empiezan con "PK".
      const [first, second] = new Uint8Array(bytes);
      if (first === 0x50 && second === 0x4b) return setError("Ese archivo es de Excel. Guárdalo como CSV y súbelo de nuevo.");
      const rows = parseCsv(decodeCsv(bytes));
      if (rows.length < 2) return setError("El archivo necesita una fila de encabezados y al menos una fila de datos.");
      const guesses: Partial<Record<K, number>> = {};
      for (const column of columns) {
        const index = rows[0].findIndex((header) => column.guess.test(header));
        if (index >= 0) guesses[column.key] = index;
      }
      setPicked(guesses);
      setTable(rows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No pudimos leer el archivo.");
    }
  }

  const ready = columns.every((column) => !column.required || picked[column.key] !== undefined);
  return (
    <div className="stack">
      <Field label="Archivo CSV" hint="Hasta 5 MB.">
        <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => read(event.target.files?.[0])} />
      </Field>
      {error && <p className="notice notice--error" role="alert">{error}</p>}
      {table && (
        <>
          <p className="small muted">Confirma qué columna de tu archivo corresponde a cada dato.</p>
          <div className="form-grid">
            {columns.map((column) => (
              <Field key={column.key} label={column.required ? column.label : `${column.label} (opcional)`}>
                <select
                  value={picked[column.key] ?? ""}
                  disabled={busy}
                  onChange={(event) =>
                    setPicked({ ...picked, [column.key]: event.target.value === "" ? undefined : Number(event.target.value) })
                  }
                >
                  <option value="">{column.required ? "Elige una columna" : "Sin columna"}</option>
                  {table[0].map((header, index) => (
                    <option key={index} value={index}>{header || `Columna ${index + 1}`}</option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
          <div>
            <button
              type="button"
              className="button button--quiet"
              disabled={busy || !ready}
              onClick={() =>
                onRows(
                  table.slice(1).map(
                    (row) =>
                      Object.fromEntries(
                        columns.map(({ key }) => [key, picked[key] === undefined ? "" : (row[picked[key]] ?? "")]),
                      ) as Record<K, string>,
                  ),
                )
              }
            >
              Ver vista previa
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function IssueList({ title, issues }: { title: string; issues: ImportIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <details className="role-guide">
      <summary>{title} ({issues.length})</summary>
      <dl>
        {issues.map((issue, index) => (
          <div key={index} style={{ overflowWrap: "anywhere" }}>
            <dt>{issue.item}</dt>
            <dd>{issue.reason}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Summary({ report, noun, children }: { report: Report; noun: string; children?: ReactNode }) {
  return (
    <div className="stack stack--tight" role="status">
      <p className={`notice ${report.errors.length ? "notice--info" : "notice--ok"}`}>
        {noun}: {report.imported} · Omitidos: {report.skipped.length} · Errores: {report.errors.length}
      </p>
      {children}
      <IssueList title="Omitidos" issues={report.skipped} />
      <IssueList title="Errores" issues={report.errors} />
      <IssueList title="Avisos sobre el contenido" issues={report.notes ?? []} />
    </div>
  );
}

function CoursesImport({ slug, token }: { slug: string; token: string | null }) {
  const [preview, setPreview] = useState<{ courses: ImportCourse[]; issues: ImportIssue[]; taken: string[] } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function show(load: () => Promise<ReturnType<typeof coursesFromRows> | string>) {
    setBusy("Preparando la vista previa…");
    setError("");
    setPreview(null);
    setReport(null);
    try {
      const loaded = await load();
      if (typeof loaded === "string") return setError(loaded);
      const check = await checkCourses(slug, loaded.courses.map((course) => course.title));
      if (!check.data) return setError(check.error ?? offline);
      setPreview({ ...loaded, taken: check.data });
    } catch {
      setError("No pudimos preparar la vista previa. Inténtalo de nuevo.");
    } finally {
      setBusy("");
    }
  }

  async function confirm() {
    if (!preview) return;
    const result: Report = { imported: 0, skipped: [], errors: [], notes: preview.issues };
    for (const [index, course] of preview.courses.entries()) {
      setBusy(`Importando curso ${index + 1} de ${preview.courses.length}…`);
      if (new Blob([JSON.stringify(course)]).size > importLimits.courseBytes) {
        result.errors.push({ item: course.title, reason: "El curso tiene demasiado texto para importarlo de una vez." });
        continue;
      }
      try {
        const { data, error: failure } = await importCourse(slug, course);
        if (data?.status === "imported") result.imported += 1;
        else if (data) result.skipped.push({ item: course.title, reason: data.detail ?? "" });
        else result.errors.push({ item: course.title, reason: failure ?? offline });
      } catch {
        result.errors.push({ item: course.title, reason: offline });
      }
    }
    setBusy("");
    setPreview(null);
    setReport(result);
  }

  const fresh = preview ? preview.courses.filter((course) => !preview.taken.includes(course.title)).length : 0;
  return (
    <section className="panel stack">
      <h2>Cursos</h2>
      {token === null ? (
        <>
          <p className="small muted">
            Una fila por lección. Descarga la plantilla, complétala con tus cursos y súbela. También sirve otro CSV con columnas de curso y lección.
          </p>
          <div>
            <button type="button" className="button button--quiet button--small" onClick={() => saveCsv("plantilla-cursos.csv", template)}>
              Descargar plantilla
            </button>
          </div>
          <CsvSource columns={courseColumns} busy={Boolean(busy)} onRows={(rows) => show(async () => coursesFromRows(rows))} />
        </>
      ) : (
        <div>
          <button
            type="button"
            className="button button--quiet"
            disabled={Boolean(busy) || !token.trim()}
            onClick={() =>
              show(async () => {
                const { data, error: failure } = await loadCircleCourses(slug, token);
                return data ? coursesFromCircle(data) : (failure ?? offline);
              })
            }
          >
            Traer cursos de Circle
          </button>
        </div>
      )}
      <div aria-live="polite">
        {busy && <p className="small muted">{busy}</p>}
        {error && <p className="notice notice--error">{error}</p>}
      </div>
      {preview && !busy && (
        <div className="stack">
          {preview.courses.length === 0 ? (
            <p className="notice notice--info">No encontramos cursos para importar.</p>
          ) : (
            <div className="table-wrap">
              <table className="table table--compact">
                <thead><tr><th>Curso</th><th>Módulos</th><th>Lecciones</th><th>Estado</th></tr></thead>
                <tbody>
                  {preview.courses.map((course, index) => (
                    <tr key={index}>
                      <td>{course.title}</td>
                      <td className="tabular">{course.modules.length}</td>
                      <td className="tabular">{course.modules.reduce((total, item) => total + item.lessons.length, 0)}</td>
                      <td>{preview.taken.includes(course.title) ? <span className="tag">Ya existe</span> : <span className="tag tag--ok">Nuevo</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <IssueList title="Avisos" issues={preview.issues} />
          {fresh > 0 && (
            <>
              <p className="small muted">Entran como borrador: nadie los ve hasta que los publiques.</p>
              <div><button type="button" className="button button--primary" onClick={confirm}>Importar cursos ({fresh})</button></div>
            </>
          )}
        </div>
      )}
      {report && <Summary report={report} noun="Cursos importados" />}
    </section>
  );
}

function MembersImport({ slug, token }: { slug: string; token: string | null }) {
  const [preview, setPreview] = useState<{ members: ImportMember[]; issues: ImportIssue[]; known: Record<string, string> } | null>(null);
  const [report, setReport] = useState<(Report & { links: MemberOutcome[] }) | null>(null);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function show(load: () => Promise<ImportMember[] | string>) {
    setBusy("Preparando la vista previa…");
    setError("");
    setPreview(null);
    setReport(null);
    setNotify(false);
    try {
      const people = await load();
      if (typeof people === "string") return setError(people);
      const loaded = membersFrom(people);
      const check = await checkMembers(slug, loaded.members.map((member) => member.email));
      if (!check.data) return setError(check.error ?? offline);
      setPreview({ ...loaded, known: check.data });
    } catch {
      setError("No pudimos preparar la vista previa. Inténtalo de nuevo.");
    } finally {
      setBusy("");
    }
  }

  const fresh = preview ? preview.members.filter((member) => !preview.known[member.email]) : [];

  async function confirm() {
    if (!preview) return;
    if (notify && !window.confirm(`Se enviará un correo a ${fresh.length} personas. ¿Continuar?`)) return;
    const result = {
      imported: 0,
      skipped: Object.entries(preview.known).map(([item, reason]) => ({ item, reason })),
      errors: [...preview.issues],
      links: [] as MemberOutcome[],
    };
    for (let start = 0; start < fresh.length; start += importLimits.membersPerCall) {
      setBusy(`Importando personas: ${start} de ${fresh.length}…`);
      const chunk = fresh.slice(start, start + importLimits.membersPerCall);
      let failure = offline;
      try {
        const response = await importMembers(slug, chunk, notify);
        if (response.data) {
          for (const outcome of response.data) {
            if (outcome.status === "imported") {
              result.imported += 1;
              result.links.push(outcome);
            } else {
              const list = outcome.status === "skipped" ? result.skipped : result.errors;
              list.push({ item: outcome.email, reason: outcome.detail ?? "" });
            }
          }
          continue;
        }
        failure = response.error ?? offline;
      } catch {
        // Se informa abajo junto con el resto que quedó sin procesar.
      }
      result.errors.push(...fresh.slice(start).map((member) => ({ item: member.email, reason: failure })));
      break;
    }
    setBusy("");
    setPreview(null);
    setReport(result);
  }

  const unsent = report?.links.filter((outcome) => outcome.detail).length ?? 0;
  return (
    <section className="panel stack">
      <h2>Usuarios</h2>
      {token !== null && (
        <>
          <div>
            <button
              type="button"
              className="button button--quiet"
              disabled={Boolean(busy) || !token.trim()}
              onClick={() =>
                show(async () => {
                  const { data, error: failure } = await loadCircleMembers(slug, token);
                  return data ?? failure ?? offline;
                })
              }
            >
              Traer usuarios de Circle
            </button>
          </div>
          <p className="small muted">O sube el CSV que exportaste desde Circle:</p>
        </>
      )}
      <CsvSource
        columns={memberColumns}
        busy={Boolean(busy)}
        onRows={(rows) => show(async () => rows.map((row) => ({ email: row.email, name: `${row.name} ${row.lastName}` })))}
      />
      <div aria-live="polite">
        {busy && <p className="small muted">{busy}</p>}
        {error && <p className="notice notice--error">{error}</p>}
      </div>
      {preview && !busy && (
        <div className="stack">
          <p>
            <strong>{fresh.length}</strong> por invitar · <strong>{Object.keys(preview.known).length}</strong> ya registradas o invitadas ·{" "}
            <strong>{preview.issues.length}</strong> con problemas
          </p>
          {preview.members.length > 0 && (
            <div className="table-wrap">
              <table className="table table--compact">
                <thead><tr><th>Correo</th><th>Nombre</th><th>Estado</th></tr></thead>
                <tbody>
                  {preview.members.slice(0, PREVIEW_ROWS).map((member) => (
                    <tr key={member.email}>
                      <td>{member.email}</td>
                      <td>{member.name}</td>
                      <td>{preview.known[member.email] ?? <span className="tag tag--ok">Nueva</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {preview.members.length > PREVIEW_ROWS && (
            <p className="small muted">Se muestran las primeras {PREVIEW_ROWS} de {preview.members.length}.</p>
          )}
          <IssueList title="Con problemas" issues={preview.issues} />
          {fresh.length > 0 && (
            <>
              <p className="small muted">
                Cada persona recibe una invitación de Estudiante que vence en 14 días. Al aceptarla escribe su nombre y crea su contraseña.
              </p>
              <label className="row">
                <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
                Enviar la invitación por correo a {fresh.length} personas
              </label>
              {!notify && <p className="small muted">Sin marcarla no sale ningún correo: al terminar descargas los enlaces y los compartes tú.</p>}
              <div><button type="button" className="button button--primary" onClick={confirm}>Crear invitaciones ({fresh.length})</button></div>
            </>
          )}
        </div>
      )}
      {report && (
        <Summary report={report} noun="Invitaciones creadas">
          {unsent > 0 && <p className="notice notice--info">{unsent} correos no salieron. Comparte esos enlaces desde el archivo.</p>}
          {report.links.length > 0 && (
            <div className="stack stack--tight">
              <div>
                <button
                  type="button"
                  className="button button--quiet"
                  onClick={() =>
                    saveCsv("invitaciones.csv", [
                      ["correo", "enlace", "nota"],
                      ...report.links.map((outcome) => [outcome.email, outcome.link ?? "", outcome.detail ?? ""]),
                    ])
                  }
                >
                  Descargar enlaces de invitación
                </button>
              </div>
              <p className="small muted">Descárgalos ahora: por seguridad no se guardan y no se pueden volver a ver.</p>
            </div>
          )}
        </Summary>
      )}
    </section>
  );
}

export function Importer({ slug, fromCircle }: { slug: string; fromCircle: boolean }) {
  const [token, setToken] = useState("");
  const hintId = useId();
  return (
    <div className="stack">
      {fromCircle && (
        <section className="panel">
          <Field label="Clave de API de Circle">
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              aria-describedby={hintId}
              onChange={(event) => setToken(event.target.value)}
            />
          </Field>
          <p id={hintId} className="field__hint" style={{ marginTop: 6 }}>
            Se usa solo para esta importación y no se guarda. Cada consulta cuenta en la cuota mensual de tu plan de Circle.
          </p>
        </section>
      )}
      <CoursesImport slug={slug} token={fromCircle ? token : null} />
      <MembersImport slug={slug} token={fromCircle ? token : null} />
    </div>
  );
}
