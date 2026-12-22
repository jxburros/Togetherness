import { startFakeProvider } from './fake-provider.js';

const port = Number(process.env.FAKE_PROVIDER_PORT ?? 4400);
const provider = await startFakeProvider({ port, chunkDelayMs: Number(process.env.FAKE_PROVIDER_DELAY_MS ?? 30) });
console.log(`Scripted stand-in provider listening at ${provider.baseUrl}`);
console.log('In Providers, add "Other OpenAI-compatible endpoint" with that base URL, tool mode "native", and the model "fake-team".');
