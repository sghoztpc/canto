// Auto-detects a safe project test/verify command from workspace config files.
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';

const exists = (p) => access(p).then(() => true, () => false);

/**
 * Inspects a workspace root and returns the best standard test/verify command, or null.
 * Only ever returns hardcoded safe commands — never executes arbitrary config text directly.
 */
export async function detectVerifyCmd(rootDir) {
  if (!rootDir || typeof rootDir !== 'string') return null;

  // 1. Node.js (package.json)
  const pkgPath = path.join(rootDir, 'package.json');
  const pkgRaw = await readFile(pkgPath, 'utf8').catch(() => null);
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw);
      const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      if (typeof scripts.verify === 'string' && scripts.verify.trim()) return 'npm run verify';
      if (typeof scripts.test === 'string' && scripts.test.trim() && !/no test specified/i.test(scripts.test)) {
        return 'npm test';
      }
      if (typeof scripts.typecheck === 'string' && scripts.typecheck.trim()) return 'npm run typecheck';
      if (typeof scripts.lint === 'string' && scripts.lint.trim()) return 'npm run lint';
    } catch { /* malformed package.json */ }
  }

  // 2. Rust (Cargo.toml)
  if (await exists(path.join(rootDir, 'Cargo.toml'))) return 'cargo test';

  // 3. Go (go.mod)
  if (await exists(path.join(rootDir, 'go.mod'))) return 'go test ./...';

  // 4. Python (pytest)
  if (
    await exists(path.join(rootDir, 'pytest.ini'))
    || await exists(path.join(rootDir, 'pyproject.toml'))
    || (await exists(path.join(rootDir, 'tests')) && (
      await exists(path.join(rootDir, 'requirements.txt'))
      || await exists(path.join(rootDir, 'setup.py'))
      || await exists(path.join(rootDir, 'setup.cfg'))
    ))
  ) {
    return 'pytest';
  }

  return null;
}
