/** Turns a run into evidence a person can read: what was promised, what people did, what was expected, what was seen. */
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResult, Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter';

export interface Finding {
  test: string;
  file: string;
  level: string;
  area: string;
  rule: string;
  outcome: 'kept' | 'broken' | 'unsure';
  steps: string[];
  why: string;
  screens: string[];
  measured: string[];
  seconds: number;
}

const plain = (s = '') => s.replace(/\u001b\[[0-9;]*m/g, '');
const note = (t: TestCase, type: string) => t.annotations.find((a) => a.type === type)?.description ?? '';

function stepsOf(steps: TestStep[], depth = 0): string[] {
  return steps.flatMap((s) =>
    s.category === 'test.step' || (s.category === 'expect' && s.error)
      ? [`${'  '.repeat(depth)}${s.error ? '✗' : '✓'} ${plain(s.title)}`, ...stepsOf(s.steps, depth + 1)]
      : stepsOf(s.steps, depth),
  );
}

export default class implements Reporter {
  private out = process.env.RESULTS_DIR ?? 'results/latest';
  private seen = new Map<string, { t: TestCase; runs: TestResult[] }>();

  onTestEnd(t: TestCase, r: TestResult): void {
    const e = this.seen.get(t.id) ?? { t, runs: [] };
    e.runs.push(r);
    this.seen.set(t.id, e);
  }

  onEnd(_: FullResult): void {
    mkdirSync(join(this.out, 'screens'), { recursive: true });
    const findings: Finding[] = [...this.seen.values()].map(({ t, runs }, n) => {
      const bad = runs.filter((r) => r.status !== 'passed');
      const last = runs.at(-1)!;
      const show = bad.at(-1) ?? last;
      const screens = show.attachments
        .filter((a) => a.contentType === 'image/png' && a.body)
        .map((a, i) => {
          const name = `screens/${t.parent.project()?.name}-${n}-${i}.png`;
          writeFileSync(join(this.out, name), a.body!);
          return `${a.name}|${name}`;
        });
      return {
        test: t.title,
        file: `${t.location.file.replace(/\\/g, '/').split('/tester/').at(-1)}:${t.location.line}`,
        level: note(t, 'level') || '–',
        area: note(t, 'area') || 'Generated',
        rule: note(t, 'rule') || t.title,
        // Skipped is not passed: a check that did not run proves nothing.
        outcome: last.status === 'passed' ? (bad.length ? 'unsure' : 'kept') : 'broken',
        steps: stepsOf(show.steps).slice(0, 40),
        why: bad.length
          ? plain(show.errors[0]?.message ?? show.status)
              .split('\n')
              .slice(0, 14)
              .join('\n')
          : '',
        screens,
        measured: last.annotations.filter((a) => a.type === 'measured').map((a) => a.description ?? ''),
        seconds: Math.round(runs.reduce((s, r) => s + r.duration, 0) / 1000),
      };
    });
    const file = join(this.out, 'findings.json');
    const earlier: Finding[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
    writeFileSync(file, JSON.stringify([...earlier, ...findings], null, 1));
  }
  printsToStdio = () => false;
}
