// The vision step for slides the OCR could not read ([needs-vision], lib/images.js): a model that reads images copies
// the slide's text and describes its figures. The model call is passed in, so this is testable without a provider.
import path from 'node:path';

export const VISION_PROMPT = 'This is one slide or page from course material. For a student\'s study notes: first copy every piece of visible text word for word (title, bullets, labels, numbers, formulas). Then describe each chart, diagram, table or picture: what it shows, its axes, values or parts, and its main point. Plain text. No preamble.';
// A model that cannot see the image often says so politely; that is not a description of the slide.
const CANNOT_SEE = /(can(?:no|')t|unable to|not able to) (?:see|view|read|access|open|process) (?:the |this |any |your )?(?:image|picture|attachment|file)|no image (?:was |is )?(?:attached|provided|included)/i;
export const looksLikeRefusal = (text) => CANNOT_SEE.test(String(text ?? '').slice(0, 300));

const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
export const imageMime = (file) => IMAGE_MIME[path.extname(String(file)).toLowerCase()] ?? null;

// ready: the writer list's candidates that can run now [{provider, model}]; stream(candidate) -> async iterable of
// the reply's text chunks. Only Codex, Antigravity (Gemini) and Claude read images. The first reply that is long enough and not a refusal
// wins; a model that throws is passed to onError and skipped (an abort is rethrown). Throws when none can, so the
// slide stays marked [needs-vision] and the read says why.
export async function describeWith({ ready, stream, signal = null, onError = () => {} }) {
  for (const c of (ready ?? []).filter((r) => r.provider === 'codex' || r.provider === 'antigravity' || r.provider === 'claude')) {
    try {
      let text = '';
      for await (const chunk of stream(c)) if (typeof chunk === 'string') text += chunk;
      if (text.trim().length > 20 && !looksLikeRefusal(text)) return `${text.trim()}\n(${c.provider}:${c.model})`;
    } catch (err) {
      if (signal?.aborted) throw err;
      onError(c, err);
    }
  }
  throw new Error('no model on the writer list that reads images (Codex, Antigravity or Claude) could describe it now');
}
