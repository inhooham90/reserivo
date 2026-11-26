/** Inline validation message under a form field. Renders nothing when there is no error. `id` lets the field point at it with aria-describedby. */
export function FieldError({ message, id }: { message?: string; id?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}
