/**
 * @vitest-environment node
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectDeclaredDependencies, findMissingDependencies } from '../utils/dependency-check.js';

describe('dev 启动依赖自检', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeProject(manifest: Record<string, unknown>, installed: string[]): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'openlearn-depcheck-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
    for (const name of installed) {
      mkdirSync(path.join(dir, 'node_modules', ...name.split('/')), { recursive: true });
    }
    return dir;
  }

  it('合并 dependencies 与 devDependencies 并去重排序', () => {
    expect(
      collectDeclaredDependencies({
        dependencies: { b: '1', '@scope/c': '1' },
        devDependencies: { a: '1', b: '2' },
      }),
    ).toEqual(['@scope/c', 'a', 'b']);
  });

  it('只报告 node_modules 中缺失的声明依赖', () => {
    const dir = makeProject(
      {
        dependencies: { react: '19', '@scope/missing': '1' },
        devDependencies: { vitest: '3', '@scope/present': '1' },
      },
      ['react', 'vitest', '@scope/present'],
    );
    expect(findMissingDependencies({ rootDir: dir })).toEqual(['@scope/missing']);
  });

  it('package.json 不可读时不阻塞启动', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'openlearn-depcheck-'));
    dirs.push(dir);
    expect(findMissingDependencies({ rootDir: dir })).toEqual([]);
  });
});
