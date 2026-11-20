// Codex: the user's Codex plan, signed in inside OmniRoute, as a provider of its own (id "codex").
// OmniRoute lists the models as cx/<id>, and every chat model also has cx/<id>-low, -medium, -high,
// -xhigh and -max. Canto's model ids are the bare names ("gpt-6.2-astra"); the wire name is
// cx/<id>, with the effort added when that variant exists. Effort picks the model: no effort
// parameter is sent. The call itself is OmniRoute's chat call (lib/omniroute.js).
import { listing, chatStream } from './omniroute.js';

// Canto's effort names are the same five as Codex's variants, so the mapping is the identity:
//   low -> -low, medium -> -medium, high -> -high, xhigh (Extra) -> -xhigh, max -> -max.
export const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const FAMILIES = ['Astra', 'Sol', 'Terra', 'Luna'];
const MODEL = /^gpt-(\d+(?:\.\d+)*)-(astra|sol|terra|luna)$/;

const versionParts = (v) => v.split('.').map(Number);
function newer(a, b) { // true when version a is newer than b
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

// From OmniRoute's model ids: the chat models of the four families, each family newest first, and
// which effort variants each model has. Image models, gpt-reserve and codex-auto-review are not listed.
export function codexCatalog(ids) {
  const set = new Set((ids ?? []).filter((id) => typeof id === 'string' && id.startsWith('cx/')).map((id) => id.slice(3)));
  const variants = {};
  const found = [];
  for (const id of set) {
    const m = MODEL.exec(id);
    if (!m) continue;
    found.push({ id, version: m[1], family: m[2] });
    variants[id] = CODEX_EFFORTS.filter((e) => set.has(`${id}-${e}`));
  }
  const families = FAMILIES.map((name) => {
    const list = found.filter((f) => f.family === name.toLowerCase()).sort((a, b) => (newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0));
    return { name, models: list.map((f) => f.id) };
  }).filter((f) => f.models.length);
  return { models: families.flatMap((f) => f.models), families, variants };
}

// The name sent to OmniRoute, without the cx/ prefix: "<model>-<effort>" when that variant exists, else the base model.
export function codexWireModel(model, effort, variants = {}) {
  return CODEX_EFFORTS.includes(effort) && variants[model]?.includes(effort) ? `${model}-${effort}` : model;
}

export const codex = {
  id: 'codex',
  name: 'Codex',

  async available() {
    const listed = await listing();
    if (!listed.ids) return listed;
    const { models, families, variants } = codexCatalog(listed.ids);
    if (!models.length) return { available: false, reason: 'OmniRoute lists no Codex models. Sign in to Codex in OmniRoute.', models: [] };
    // The newest Sol is the default: a good all-round model.
    const defaultModel = families.find((f) => f.name === 'Sol')?.models[0] ?? models[0];
    return { available: true, models, defaultModel, families, variants };
  },

  async *stream({ system, messages, model, effort, signal, onModel, onUsage }) {
    const { variants = {} } = await this.available();
    const wire = codexWireModel(model, effort, variants);
    onModel?.(wire); // So the reply's route line can show which variant ran.
    yield* chatStream({ system, messages, model: `cx/${wire}`, signal, name: 'Codex', hide: false, onUsage });
  },
};
