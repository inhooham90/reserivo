/** Inline validation message under a form field. Renders nothing when there is no error. `id` lets the field point at it with aria-describedby. */
export function FieldError({ message, id }: { message?: string; id?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

/** The id `FieldError` takes for the field with this id. */
export const errorId = (fieldId: string) => `${fieldId}-error`;

/**
 * Spread onto an input so a screen reader announces it as invalid and reads
 * its message with it (WCAG 1.3.1, 3.3.1). Pair with
 * `<FieldError id={errorId(fieldId)} message={message} />`.
 */
export function invalidProps(fieldId: string, message?: string | null) {
  return message ? { "aria-invalid": true as const, "aria-describedby": errorId(fieldId) } : {};
}
