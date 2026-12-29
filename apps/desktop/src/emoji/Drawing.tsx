/**
 * An emoji to choose. The font draws it, and this is the only place that says so: with pictures in
 * place of a font, nothing else would change.
 */
export const Drawing = ({ text }: { text: string }) => (
  <span className="drawing">{text}</span>
);
