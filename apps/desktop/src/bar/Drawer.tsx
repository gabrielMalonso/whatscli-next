/**
 * The name beside a picture, always there and only open in the one on screen: so the style can move
 * it, from where it is. The button says it already.
 */
export function Drawer({ name }: { name: string }) {
  return (
    <span className="drawer" aria-hidden="true">
      <span>
        <bdi>{name}</bdi>
      </span>
    </span>
  );
}
