import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

// Inspect only files in the target installation. Never start the broker during verification.
const root = path.resolve(process.argv[2] || fileURLToPath(new URL('..', import.meta.url)));
function read(relative) {
  const file = path.resolve(root, relative);
  assert.ok(file.startsWith(root + path.sep), `Outside the plugin: ${relative}`);
  const data = fs.readFileSync(file, 'utf8');
  assert.ok(data.trim(), `Empty plugin file: ${relative}`);
  return data;
}
const pkg = JSON.parse(read('package.json'));
const manifest = JSON.parse(read('.codex-plugin/plugin.json'));
assert.equal(manifest.name, 'agy-for-codex');
assert.equal(manifest.version, pkg.version, 'Plugin and npm versions differ');
const server = JSON.parse(read(manifest.mcpServers)).mcpServers.agy_for_codex;
assert.equal(server.command, 'node');
assert.equal(server.cwd, '.');
assert.deepEqual(server.args, ['./scripts/mcp-server.mjs']);
for (const script of [server.args[0], 'scripts/parent-bridge-mcp.mjs']) {
  const version = read(script).match(/serverInfo:\s*\{[^}]*version:\s*['"]([^'"]+)['"]/);
  assert.equal(version?.[1], pkg.version, `Server version mismatch in ${script}`);
}
read(manifest.interface.logo);
read(manifest.interface.composerIcon);
const onboarding = path.join(manifest.skills, 'gemini-setup');
assert.equal(path.normalize(manifest.onboardingSkill), path.join(onboarding, 'SKILL.md'));
read(manifest.onboardingSkill);
read(path.join(onboarding, 'agents/openai.yaml'));
for (const skill of ['agy-for-codex', 'gemini-review', 'gemini-parallel']) {
  const folder = path.join(manifest.skills, skill);
  read(path.join(folder, 'SKILL.md'));
  read(path.join(folder, 'agents/openai.yaml'));
  read(path.join(folder, 'assets', skill === 'agy-for-codex' ? 'gemini-subagent.svg' : `${skill}.svg`));
}
for (const file of pkg.files) {
  if (!file.endsWith('/')) read(file);
}
for (const file of ['scripts/mcp-tools.mjs', 'scripts/paths.mjs', 'scripts/agy-acp.mjs', 'scripts/cdp-host.mjs']) read(file);
const index = read('ui/dist/index.html');
for (const asset of ['assets/app.js', 'assets/app.css']) {
  assert.ok(index.includes(`./${asset}`), `UI index does not reference ${asset}`);
  const source = read(path.join('ui/dist', asset));
  if (asset.endsWith('.js')) {
    new Script(source, { filename: asset });
    assert.ok(source.includes('__agyMountReactApp'), 'Missing sidebar mount entry point');
  }
}
console.log(`Verified ${manifest.name}@${manifest.version}: MCP, skills and sidebar in ${root}`);
