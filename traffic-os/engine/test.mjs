import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const binary = await readFile(new URL('../src/traffic.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(binary);
const sim = instance.exports;

for (const [density, count] of [34, 54, 74].entries()) {
  sim.reset(density, 152);
  assert.equal(sim.vehicleCount(), count);
  const cars = new Float32Array(sim.memory.buffer, sim.vehicles(), count * 3);
  const before = cars.slice();
  for (let frame = 0; frame < 60 * 180; frame++) {
    sim.advance(0);
    if (frame % 30 !== 0) continue;
    assert.equal(cars[1], 0, 'camera follows the player');
    for (let i = 0; i < cars.length; i += 3) {
      assert(cars[i] >= -.25 && cars[i] <= 4.25, 'dot stays on the road');
      assert(Number.isFinite(cars[i + 1]) && cars[i + 2] > 0, 'traffic keeps flowing');
      if (i < 12) assert(cars[i + 1] > -91 && cars[i + 1] < 172, 'racers stay in view');
    }
  }
  assert(sim.metres() > 0 && sim.overtakes() > 0);
  sim.reset(density, 152);
  assert.equal(sim.metres(), 0);
  assert.equal(sim.overtakes(), 0);
  assert.deepEqual(cars, before, 'reset restores the whole starting field');
}

sim.reset(1, 152);
sim.setAutopilot(0);
assert.equal(sim.playerLane(), 2);
assert.equal(sim.steer(-1), 1);
assert.equal(sim.playerLane(), 1);
const player = new Float32Array(sim.memory.buffer, sim.vehicles(), 3);
const startingSpeed = player[2];
for (let i = 0; i < 60; i++) sim.advance(1);
assert(player[2] > startingSpeed, 'acceleration');
for (let i = 0; i < 240; i++) sim.advance(-1);
assert.equal(player[2], 0, 'braking');
sim.setAutopilot(1);
for (let i = 0; i < 120; i++) sim.advance(0);
assert(player[2] > 0, 'autopilot can take over from a stop');
console.log('Traffic engine checks passed.');