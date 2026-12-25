import fs from 'node:fs';
import path from 'node:path';
import { steeringInventory } from './steering-inventory.js';

/** Write STEERING.md: everything agents are told and given, from the code as it is. */
const root = path.resolve(import.meta.dirname, '..');
fs.writeFileSync(path.join(root, 'STEERING.md'), steeringInventory(root));
console.log('STEERING.md written.');
