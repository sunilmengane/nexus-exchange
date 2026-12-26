// story: C3-01 · One step saved through the website's server (PUT /api/kyc/steps/{step}); the
// API's field codes come back so the form can say what to fix.
export type SaveResult = { ok: true } | { ok: false; fields: { path: string; code: string }[] };

export async function saveStep(step: string, body: unknown): Promise<SaveResult> {
  try {
    const res = await fetch(`/api/kyc/steps/${step}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const problem = (await res.json().catch(() => ({}))) as {
      fields?: { path: string; code: string }[];
    };
    return { ok: false, fields: problem.fields ?? [] };
  } catch {
    return { ok: false, fields: [] };
  }
}

export const fieldCode = (fields: { path: string; code: string }[], path: string) =>
  fields.find((f) => f.path === path || f.path.startsWith(`${path}.`))?.code ?? null;

/** The API's path names this field (an array field's items, e.g. `nationality.0`, count as it). */
export const matches = (apiPath: string, path: string) =>
  apiPath === path || apiPath.startsWith(`${path}.`);

/** The element id of a field's error message, from the form's id and the API's field path. */
export const errorId = (formId: string, path: string) =>
  `${formId}-err-${path.replace(/[^a-zA-Z0-9]/g, '-')}`;

/**
 * WCAG 1.3.1, 3.3.1: the attributes that tie a field to the API's refusal of it, so it is announced as invalid with its message.
 */
export function invalidProps(
  fields: { path: string; code: string }[] | null,
  formId: string,
  path: string,
): { 'aria-invalid'?: true; 'aria-describedby'?: string } {
  if (!fields?.some((f) => matches(f.path, path))) return {};
  return { 'aria-invalid': true, 'aria-describedby': errorId(formId, path) };
}

/** WCAG 3.3.1: after a refused save the first invalid field in the form takes the focus. */
export function focusFirstInvalid(form: HTMLFormElement | null) {
  form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}
