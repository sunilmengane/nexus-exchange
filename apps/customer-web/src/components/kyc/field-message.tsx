// story: C3-01 · WCAG 3.3.1 · The message under a field the API refused, with the id the field's
// aria-describedby names. Known codes have their own copy; any other says to check the answer.
import { t, type MessageKey } from '@nexus/i18n';
import { FieldError } from '@nexus/ui';
import { errorId, matches } from './save-step';

export function FieldMessage({
  fields,
  formId,
  path,
  messages = {},
}: {
  fields: { path: string; code: string }[] | null;
  formId: string;
  path: string;
  messages?: Partial<Record<string, MessageKey>>;
}) {
  const code = fields?.find((f) => matches(f.path, path))?.code;
  if (!code) return null;
  return (
    <FieldError id={errorId(formId, path)}>{t(messages[code] ?? 'kyc.fieldInvalid')}</FieldError>
  );
}
