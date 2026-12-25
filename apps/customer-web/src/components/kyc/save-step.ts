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
