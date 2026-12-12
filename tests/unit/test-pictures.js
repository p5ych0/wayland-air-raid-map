// SPDX-License-Identifier: MIT
import {test, run, assertTrue as assert, assertEqual, assertDeepEqual, assertNear} from '../lib/assert.js';
import {pictureGroups} from '../../updater/pictures.js';

test('pictureGroups: same size shares a group', () =>
  assertDeepEqual(pictureGroups([{name: 'A', width: 1920, height: 1080, scale: 1}, {name: 'B', width: 1920, height: 1080, scale: 1}]).map(g => g.outputs), [['A', 'B']]));
test('pictureGroups: other scale is another group', () => assertEqual(pictureGroups([
  {name: 'A', width: 1920, height: 1080, scale: 1}, {name: 'B', width: 1920, height: 1080, scale: 2}]).length, 2));
test('pictureGroups: 8K is capped, aspect kept', () => {
  const [g] = pictureGroups([{name: 'A', width: 7680, height: 4320, scale: 2}]);
  assert(g.layout.width * g.layout.height <= 16600000);
  assertNear(g.layout.width / g.layout.height, 16 / 9, 0.01);
});
test('pictureGroups: 1080p is exact', () => assertDeepEqual(
  pictureGroups([{name: 'A', width: 1920, height: 1080, scale: 1}])[0].layout.monitors[0],
  {x: 0, y: 0, width: 1920, height: 1080, scale: 1}));
test('pictureGroups: key and first-seen order', () => {
  const groups = pictureGroups([{name: 'A', width: 100, height: 50, scale: 1.5}, {name: 'B', width: 10, height: 5, scale: 1},
    {name: 'C', width: 100, height: 50, scale: 1.5}]);
  assertDeepEqual(groups.map(g => g.key), ['100x50@1.5', '10x5@1']);
  assertDeepEqual(groups[0].outputs, ['A', 'C']);
});

run();
