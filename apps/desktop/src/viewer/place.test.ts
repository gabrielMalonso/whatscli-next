import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeOver, within } from './place.ts';

const large = { left: 100, top: 50, width: 800, height: 400 };

test('a large photo stands exactly over the small one of the same message, cut as it is', () => {
  // As wide for its height, so nothing is cut.
  assert.deepEqual(
    placeOver({ left: 600, top: 300, width: 200, height: 100 }, 10, large),
    {
      transformOrigin: '0px 0px',
      transform: 'translate(500px, 250px) scale(0.25)',
      clipPath: 'inset(0px 0px 0px 0px round 40px)',
    },
  );
  // A square of the panel shows only its middle.
  assert.deepEqual(
    placeOver({ left: 600, top: 300, width: 100, height: 100 }, 10, large),
    {
      transformOrigin: '0px 0px',
      transform: 'translate(450px, 250px) scale(0.25)',
      clipPath: 'inset(0px 200px 0px 200px round 40px)',
    },
  );
});

test('of what scrolls, the page that shows stands over the card, and nothing beside it', () => {
  const page = within({ left: 300, top: -500, width: 400, height: 750 }, large);
  assert.deepEqual(page, { left: 300, top: 50, width: 400, height: 200 });
  assert.deepEqual(
    placeOver({ left: 20, top: 500, width: 40, height: 20 }, 1, page, large),
    {
      transformOrigin: '200px 0px',
      transform: 'translate(-280px, 450px) scale(0.1)',
      clipPath: 'inset(0px 200px 200px 200px round 10px)',
    },
  );
});
