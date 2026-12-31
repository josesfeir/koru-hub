/** Países donde puede operar una comunidad: fija zona horaria, idioma y escala de notas. */
export const countries = [
  { code: "CL", name: "Chile", timezone: "America/Santiago", locale: "es-CL" },
  { code: "AR", name: "Argentina", timezone: "America/Argentina/Buenos_Aires", locale: "es-AR" },
  { code: "BO", name: "Bolivia", timezone: "America/La_Paz", locale: "es-BO" },
  { code: "BR", name: "Brasil", timezone: "America/Sao_Paulo", locale: "pt-BR" },
  { code: "CO", name: "Colombia", timezone: "America/Bogota", locale: "es-CO" },
  { code: "CR", name: "Costa Rica", timezone: "America/Costa_Rica", locale: "es-CR" },
  { code: "EC", name: "Ecuador", timezone: "America/Guayaquil", locale: "es-EC" },
  { code: "SV", name: "El Salvador", timezone: "America/El_Salvador", locale: "es-SV" },
  { code: "ES", name: "España", timezone: "Europe/Madrid", locale: "es-ES" },
  { code: "US", name: "Estados Unidos", timezone: "America/New_York", locale: "es-US" },
  { code: "GT", name: "Guatemala", timezone: "America/Guatemala", locale: "es-GT" },
  { code: "HN", name: "Honduras", timezone: "America/Tegucigalpa", locale: "es-HN" },
  { code: "MX", name: "México", timezone: "America/Mexico_City", locale: "es-MX" },
  { code: "NI", name: "Nicaragua", timezone: "America/Managua", locale: "es-NI" },
  { code: "PA", name: "Panamá", timezone: "America/Panama", locale: "es-PA" },
  { code: "PY", name: "Paraguay", timezone: "America/Asuncion", locale: "es-PY" },
  { code: "PE", name: "Perú", timezone: "America/Lima", locale: "es-PE" },
  { code: "DO", name: "República Dominicana", timezone: "America/Santo_Domingo", locale: "es-DO" },
  { code: "UY", name: "Uruguay", timezone: "America/Montevideo", locale: "es-UY" },
  { code: "VE", name: "Venezuela", timezone: "America/Caracas", locale: "es-VE" },
] as const;

export type CountryCode = (typeof countries)[number]["code"];

export const countryCodes = countries.map((country) => country.code) as [CountryCode, ...CountryCode[]];

export function countryByCode(code: string) {
  return countries.find((country) => country.code === code);
}
