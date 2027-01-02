/**
 * Calls with the engine of the bundle in a directory, as in real use, until its native file asks
 * the media server for a connection. Only a server of WhatsApp can answer that. In a process of its
 * own, because the engine cannot give up a server before its 10 s are over.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as engine from '../../src/call-engine.js';
import { callPair } from '../call-loopback.js';
import { eventually } from '../helpers.js';

const file = pathToFileURL(join(process.argv[2]!, 'call-engine.js')).href;
const { createCallEngine } = (await import(file)) as typeof engine;
const pair = await callPair(createCallEngine, 'as in real use');
await pair.place();
/** A binding of STUN, from ICE. */
await eventually(() => pair.packets.some((it) => it.readUInt16BE(0) === 1));
process.stdout.write('asked\n', () => process.exit());
