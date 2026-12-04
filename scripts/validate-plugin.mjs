#!/usr/bin/env node
/**
 * Neon Christmas Plugin & Repo Validator
 * Enforces Antigravity native plugin schema, SKILL.md frontmatter, hooks.json contract,
 * zero-duplication .agents/skills.json wiring, and secret/private-vault hygiene.
 * Delegates to `agy plugin validate --strict` automatically if `agy` is installed on PATH.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const targetArg = process.argv[2] || '.';
const ROOT = path.resolve(process.cwd(), targetArg);

const ALLOWED_PLUGIN_FIELDS = new Set([
  'name',
  'displayName',
  'version',
  'description',
  'logo',
  'suggestedPrompts',
  'author',
  'homepage',
  'repository',
  'disabled'
]);

const VALID_HOOK_EVENTS = new Set([
  'SessionStart',
  'PreToolUse',
  'PostToolUse',
  'PreInvocation',
  'PostInvocation',
  'Stop'
]);

const GROUPED_HOOK_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const ALLOWED_LOGO_EXTS = new Set(['.png', '.svg', '.jpg', '.jpeg', '.webp']);

const errors = [];
const warnings = [];
const passes = [];

const C = {
  reset: '\x1b[0m',
  amber: '\x1b[38;5;208m',
  core: '\x1b[38;5;230m',
  muted: '\x1b[38;5;137m',
  red: '\x1b[38;5;196m',
  green: '\x1b[38;5;114m'
};

function ok(msg) {
  passes.push(msg);
}
function warn(msg) {
  warnings.push(msg);
}
function fail(msg) {
  errors.push(msg);
}

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    fail(`${label}: invalid JSON (${err.message})`);
    return undefined;
  }
}

function validatePluginManifest() {
  const manifestPath = path.join(ROOT, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    fail('Missing root plugin.json manifest.');
    return;
  }

  const manifest = readJson(manifestPath, 'plugin.json');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('plugin.json must be a JSON object.');
    return;
  }

  for (const key of Object.keys(manifest)) {
    if (!ALLOWED_PLUGIN_FIELDS.has(key)) {
      fail(`plugin.json contains unsupported top-level key "${key}" (Antigravity loader silently drops unknown keys).`);
    }
  }

  if (!manifest.name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.name)) {
    fail(`plugin.json "name" must be lowercase kebab-case (got "${manifest.name || ''}").`);
  }
  if (!manifest.description || typeof manifest.description !== 'string' || manifest.description.trim().length < 15) {
    fail('plugin.json requires a meaningful "description" string (>= 15 chars).');
  }
  if (manifest.logo) {
    const ext = path.extname(manifest.logo).toLowerCase();
    if (manifest.logo.startsWith('/') || manifest.logo.startsWith('http')) {
      fail(`plugin.json "logo" must be a relative path inside the plugin (got "${manifest.logo}").`);
    } else if (!ALLOWED_LOGO_EXTS.has(ext)) {
      fail(`plugin.json "logo" has unsupported extension "${ext}".`);
    } else if (!fs.existsSync(path.join(ROOT, manifest.logo))) {
      fail(`plugin.json "logo" file not found at "${manifest.logo}".`);
    } else {
      ok(`Logo verified (${manifest.logo})`);
    }
  }

  if (manifest.suggestedPrompts !== undefined) {
    if (!Array.isArray(manifest.suggestedPrompts)) {
      fail('plugin.json "suggestedPrompts" must be an array of strings.');
    } else if (manifest.suggestedPrompts.length > 3) {
      warn(`plugin.json has ${manifest.suggestedPrompts.length} suggestedPrompts (Antigravity ignores prompts beyond 3).`);
    }
  }

  if (manifest.homepage && !manifest.homepage.startsWith('https://')) {
    fail('plugin.json "homepage" must start with https://.');
  }
  if (manifest.repository) {
    const repoUrl = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository.url;
    if (!repoUrl || !repoUrl.startsWith('https://')) {
      fail('plugin.json "repository" URL must start with https://.');
    }
  }

  ok(`plugin.json manifest valid ("${manifest.name}" v${manifest.version || '0.0.0'})`);
}

function validateSkills() {
  const skillsDir = path.join(ROOT, 'skills');
  if (!fs.existsSync(skillsDir)) {
    warn('No root skills/ directory found.');
    return;
  }

  const dirs = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'));

  if (dirs.length === 0) {
    warn('skills/ directory exists but contains no skill folders.');
    return;
  }

  for (const dir of dirs) {
    const skillPath = path.join(skillsDir, dir.name, 'SKILL.md');
    if (!fs.existsSync(skillPath)) {
      fail(`skills/${dir.name}/ is missing required SKILL.md.`);
      continue;
    }

    const raw = fs.readFileSync(skillPath, 'utf8');
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) {
      fail(`skills/${dir.name}/SKILL.md is missing YAML frontmatter (--- ... ---).`);
      continue;
    }

    const fm = fmMatch[1];
    const nameMatch = fm.match(/^name:\s*["']?([a-z0-9-]+)["']?\s*$/m);
    const hasDesc = /^description:\s*\S+/m.test(fm);

    if (!nameMatch) {
      fail(`skills/${dir.name}/SKILL.md frontmatter requires lowercase kebab-case "name".`);
    } else if (nameMatch[1] !== dir.name) {
      warn(`skills/${dir.name}/SKILL.md frontmatter name "${nameMatch[1]}" differs from folder "${dir.name}".`);
    }

    if (!hasDesc) {
      fail(`skills/${dir.name}/SKILL.md frontmatter requires a non-empty "description".`);
    }

    ok(`Skill verified (skills/${dir.name}/SKILL.md)`);
  }

  const skillsJsonPath = path.join(ROOT, '.agents', 'skills.json');
  if (fs.existsSync(skillsJsonPath)) {
    const cfg = readJson(skillsJsonPath, '.agents/skills.json');
    const pointsToSkills = cfg?.entries?.some((e) => e.path === 'skills' || e.path === './skills');
    if (pointsToSkills) {
      ok('Zero-duplication .agents/skills.json points to ./skills');
    } else {
      warn('.agents/skills.json does not reference ./skills.');
    }
  } else {
    warn('Missing .agents/skills.json (recommended for zero-duplication local workspace discovery).');
  }
}

function validateHooks() {
  if (fs.existsSync(path.join(ROOT, 'hooks', 'hooks.json'))) {
    fail('Found hooks/hooks.json — native Antigravity plugins MUST place hooks.json at the plugin root.');
  }

  const hooksPath = path.join(ROOT, 'hooks.json');
  if (!fs.existsSync(hooksPath)) return;

  const hooks = readJson(hooksPath, 'hooks.json');
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) {
    fail('hooks.json must be a top-level object keyed by hook name.');
    return;
  }

  for (const [hookName, cfg] of Object.entries(hooks)) {
    if (!cfg || typeof cfg !== 'object') {
      fail(`hooks.json "${hookName}" must be an object.`);
      continue;
    }
    for (const [key, val] of Object.entries(cfg)) {
      if (key === 'enabled') continue;
      if (!VALID_HOOK_EVENTS.has(key)) {
        fail(`hooks.json "${hookName}" uses unknown event "${key}".`);
        continue;
      }
      if (!Array.isArray(val)) {
        fail(`hooks.json "${hookName}.${key}" must be an array.`);
        continue;
      }

      if (GROUPED_HOOK_EVENTS.has(key)) {
        for (const group of val) {
          if (typeof group.matcher !== 'string' || !Array.isArray(group.hooks)) {
            fail(`hooks.json "${hookName}.${key}" entries must be grouped with "matcher" and "hooks" array.`);
          }
        }
      } else {
        for (const handler of val) {
          if (!handler || typeof handler.command !== 'string' || !handler.command.trim()) {
            fail(`hooks.json "${hookName}.${key}" flat handlers require a non-empty "command" string.`);
          }
          if (handler.type && handler.type !== 'command') {
            fail(`hooks.json "${hookName}.${key}" only supports handler type "command".`);
          }
        }
      }
    }
    ok(`Hook verified ("${hookName}" in hooks.json)`);
  }
}

function validateRules() {
  const rulesFile = path.join(ROOT, 'rules', 'AGENTS.md');
  if (!fs.existsSync(rulesFile)) return;
  const content = fs.readFileSync(rulesFile, 'utf8');
  if (content.startsWith('---')) {
    warn('rules/AGENTS.md starts with frontmatter — plugin rules should be plain Markdown without YAML frontmatter.');
  } else {
    ok('Plugin rules verified (rules/AGENTS.md)');
  }
}

function validateHygiene() {
  if (fs.existsSync(path.join(ROOT, '.env'))) {
    warn('.env file exists in repo root — ensure it is gitignored and never staged.');
  }

  const privateDir = path.join(ROOT, 'memory', 'private');
  if (fs.existsSync(privateDir)) {
    const entries = fs.readdirSync(privateDir).filter((f) => f !== '.gitkeep');
    if (entries.length > 0 && fs.existsSync(path.join(ROOT, '.git'))) {
      try {
        const tracked = execFileSync('git', ['ls-files', 'memory/private'], { cwd: ROOT, encoding: 'utf8' })
          .split(/\r?\n/)
          .filter((f) => f && !f.endsWith('.gitkeep'));
        if (tracked.length > 0) {
          fail(`Private vault files are tracked by Git: ${tracked.join(', ')}`);
        }
      } catch {
        // Ignore if not a git repo yet
      }
    }
    ok('Private Second Brain boundary clean (memory/private/)');
  }

  // Lightweight secret scan across root config files
  const secretPatterns = [
    /AIza[0-9A-Za-z\-_]{35}/,
    /ghp_[0-9A-Za-z]{36}/,
    /sk-[0-9A-Za-z]{32,}/,
    /xox[baprs]-[0-9A-Za-z-]{10,}/
  ];

  const filesToScan = ['plugin.json', 'hooks.json', 'README.md', 'registry/days.json']
    .map((f) => path.join(ROOT, f))
    .filter((f) => fs.existsSync(f));

  for (const file of filesToScan) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of secretPatterns) {
      if (pattern.test(content)) {
        fail(`Potential hardcoded secret detected in ${path.relative(ROOT, file)}!`);
      }
    }
  }
}

function tryAgyCliValidation() {
  const probe = spawnSync('which', ['agy'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    warn('`agy` CLI not on PATH — ran strict local Antigravity schema validator instead.');
    return;
  }

  const res = spawnSync('agy', ['plugin', 'validate', '--strict', ROOT], { encoding: 'utf8' });
  if (res.status === 0) {
    ok('`agy plugin validate --strict` passed');
  } else {
    fail(`\`agy plugin validate --strict\` failed:\n${res.stderr || res.stdout}`);
  }
}

console.log(`\n${C.amber}✦ NEON PLUGIN VALIDATOR${C.reset} ${C.muted}(${ROOT})${C.reset}\n`);

validatePluginManifest();
validateSkills();
validateHooks();
validateRules();
validateHygiene();
tryAgyCliValidation();

for (const p of passes) console.log(`  ${C.green}✓${C.reset} ${p}`);
for (const w of warnings) console.log(`  ${C.amber}!${C.reset} ${C.muted}${w}${C.reset}`);
for (const e of errors) console.log(`  ${C.red}✗${C.reset} ${e}`);

console.log('');
if (errors.length > 0) {
  console.log(`${C.red}FAILED${C.reset} (${errors.length} error(s), ${warnings.length} warning(s))\n`);
  process.exit(1);
}

console.log(`${C.core}✦ PASSED${C.reset} (${passes.length} checks green, ${warnings.length} warning(s))\n`);
