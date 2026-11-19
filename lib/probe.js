// Probing the links of a job: before the first work round Canto opens each `unvisited` address once with the
// saved-profile browser (the browser-full connector), and the result is classified by lib/access.js (a sign-in
// page becomes `needs-login`, so it reaches the blocker card). This happens in the server, not as a model turn.
// If the browser is not running, the address stays `unvisited` with the note "probe failed", and the model tries.

export const PROBE_FAILED = 'probe failed';
export const PROBE_TOOL = 'mcp__browser-full__browser_navigate';
const MAX_PROBES = 30;

// Does this source still need its one probe? Only unvisited ones that were not probed (and failed) before.
export const needsProbe = (source) => source?.state === 'unvisited' && !String(source.note ?? '').startsWith(PROBE_FAILED);

// visit(url) -> { status: 'ok' | 'error' | 'down', result: text }   (down: the browser connector is not running)
// record(url, visit result) writes the answer to the job (server.js).
// Returns the addresses probed, in order.
export async function probeSources(sources, { visit, record, max = MAX_PROBES }) {
  const probed = [];
  for (const source of (sources ?? []).filter(needsProbe).slice(0, max)) {
    let seen;
    try {
      seen = await visit(source.url);
    } catch (err) {
      seen = { status: 'down', result: String(err?.message ?? err) };
    }
    await record(source.url, seen);
    probed.push(source.url);
  }
  return probed;
}
