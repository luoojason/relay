import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

describe('plugin.json', () => {
  it('parses and has required fields', () => {
    const raw = readFileSync(resolve(root, '.claude-plugin/plugin.json'), 'utf8');
    const manifest = JSON.parse(raw) as Record<string, unknown>;
    expect(manifest['name']).toBe('relay');
    expect(typeof manifest['version']).toBe('string');
    expect(typeof manifest['description']).toBe('string');
    expect(manifest['hooks']).toBe('./hooks/hooks.json');
  });
});

describe('hooks/hooks.json', () => {
  it('parses and has all three hook entries with correct commands', () => {
    const raw = readFileSync(resolve(root, 'hooks/hooks.json'), 'utf8');
    const config = JSON.parse(raw) as {
      hooks: {
        SessionStart: Array<{ hooks: Array<{ type: string; command: string }> }>;
        Stop: Array<{ hooks: Array<{ type: string; command: string }> }>;
        PreCompact: Array<{ hooks: Array<{ type: string; command: string }> }>;
      };
    };

    const { SessionStart, Stop, PreCompact } = config.hooks;

    expect(SessionStart).toBeDefined();
    expect(Stop).toBeDefined();
    expect(PreCompact).toBeDefined();

    const sessionCmd = SessionStart[0]!.hooks[0]!.command;
    expect(sessionCmd).toContain('dist/cli.js');
    expect(sessionCmd).toContain('sessionstart');
    expect(sessionCmd).toContain('${CLAUDE_PLUGIN_ROOT}');

    const stopCmd = Stop[0]!.hooks[0]!.command;
    expect(stopCmd).toContain('dist/cli.js');
    expect(stopCmd).toContain('stop');
    expect(stopCmd).toContain('${CLAUDE_PLUGIN_ROOT}');

    const precompactCmd = PreCompact[0]!.hooks[0]!.command;
    expect(precompactCmd).toContain('dist/cli.js');
    expect(precompactCmd).toContain('precompact');
    expect(precompactCmd).toContain('${CLAUDE_PLUGIN_ROOT}');
  });
});

describe('commands/relay.md', () => {
  it('exists and mentions .relay/brief.md', () => {
    const path = resolve(root, 'commands/relay.md');
    expect(existsSync(path)).toBe(true);
    const content = readFileSync(path, 'utf8');
    expect(content).toContain('.relay/brief.md');
  });
});
