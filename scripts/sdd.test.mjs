// Tests de scripts/sdd.mjs: node --test scripts/sdd.test.mjs
// Cada test monta un proyecto git desechable con una copia de sdd.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SDD = join(dirname(fileURLToPath(import.meta.url)), 'sdd.mjs');
const wi = (n, { ac = `AC-00${n}`, deps = '', estado = 'pendiente', extra = '' } = {}) => `## WI-AC-00${n}
- Acceptance Checks: ${ac}
- Depende de: [${deps}]
- Rama sugerida: feature/wi-ac-00${n}
- Toca: src/${n}/**
- Estado: ${estado}
${extra}- Historial QA: []
`;
const spec = (...acs) => `# Objetivo\n\n## Acceptance Checks\n${acs.map((a) => `### ${a}\nTexto.\n`).join('\n')}
## Decisiones de diseño\n### D-001 [tema: trade-off]\nPrueba (AC): AC-001\n`;

const proyecto = (t, { especificacion = spec('AC-001 [x]', 'AC-002 [x]'), plan = `# Plan\n\n${wi(1)}\n${wi(2)}` } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'specs'));
  copyFileSync(SDD, join(dir, 'scripts/sdd.mjs'));
  const escribir = (rel, texto) => writeFileSync(join(dir, rel), texto);
  const run = (cmd, ...args) => {
    const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8' });
    return { ok: r.status === 0, salida: `${r.stdout}${r.stderr}` };
  };
  const git = (...args) => {
    const r = run('git', ...args);
    assert.ok(r.ok, r.salida);
    return r.salida.trim();
  };
  const sdd = (...args) => run(process.execPath, 'scripts/sdd.mjs', ...args);
  escribir('specs/project_specs.md', especificacion);
  if (plan) escribir('specs/work_items.md', plan);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'integration/x');
  return { dir, escribir, git, sdd };
};
// Deja WI-AC-001 verificado en su rama, con el cambio de Estado sin commitear.
const verificar = (p) => {
  assert.ok(p.sdd('rama', 'WI-AC-001').ok);
  p.sdd('estado', 'WI-AC-001', 'en-progreso');
  p.escribir('codigo.txt', 'x');
  p.sdd('estado', 'WI-AC-001', 'qa');
  p.git('add', '-A');
  p.git('commit', '-qm', 'feat(WI-AC-001): x');
  assert.ok(p.sdd('estado', 'WI-AC-001', 'verificado').ok);
};
const PUERTA = `import { existsSync } from 'node:fs';
if (process.argv[2] !== 'WI-AC-001') { console.error('ID inesperado: ' + process.argv[2]); process.exit(1); }
if (!existsSync('codigo.txt')) { console.error('no corre en la rama'); process.exit(1); }
if (existsSync('.git/cerrada')) { console.error('falta la revisión'); process.exit(1); }
`;

test('check acepta un plan correcto y uno sin plan todavía', (t) => {
  assert.match(proyecto(t).sdd('check').salida, /sin errores: 2 Acceptance Checks, 1 decisiones, 2 Work Items/);
  const r = proyecto(t, { plan: null }).sdd('check');
  assert.ok(r.ok, r.salida);
  assert.match(r.salida, /sin plan todavía/);
});

test('check detecta cada error y sale con 1', (t) => {
  const casos = [
    [{ plan: `# Plan\n\n${wi(1)}` }, /AC-002 no lo cubre/],
    [{ plan: `# Plan\n\n${wi(1)}\n${wi(1)}\n${wi(2)}` }, /WI-AC-001 está repetido/],
    [{ plan: `# Plan\n\n${wi(1, { ac: 'AC-001, AC-009' })}\n${wi(2)}` }, /cita AC-009/],
    [{ plan: `# Plan\n\n${wi(1, { deps: 'WI-AC-009' })}\n${wi(2)}` }, /depende de WI-AC-009, que no existe/],
    [{ plan: `# Plan\n\n${wi(1, { deps: 'WI-AC-002' })}\n${wi(2, { deps: 'WI-AC-001' })}` }, /en ciclo.*WI-AC-001, WI-AC-002/],
    [{ plan: `# Plan\n\n${wi(1, { estado: 'hecho' })}\n${wi(2)}` }, /Estado no válido "hecho"/],
    [{ plan: `# Plan\n\n${wi(1, { extra: '- Rol: brujo\n' })}\n${wi(2)}` }, /agents\/brujo\.md/],
    [{ especificacion: spec('AC-001 [x]', 'AC-002 [x] [bloqueado]') }, /AC-002, que está \[bloqueado\]/],
  ];
  for (const [opciones, esperado] of casos) {
    const r = proyecto(t, opciones).sdd('check');
    assert.equal(r.ok, false, r.salida);
    assert.match(r.salida, esperado);
  }
});

test('check no exige Work Item a un AC bloqueado o retirado, y la falta de Toca es un aviso', (t) => {
  const r = proyecto(t, {
    especificacion: spec('AC-001 [x]', 'AC-002 [x] [bloqueado]', 'AC-003 [x] [retirado]'),
    plan: `# Plan\n\n${wi(1).replace(/- Toca:.*\n/, '')}`,
  }).sdd('check');
  assert.ok(r.ok, r.salida);
  assert.match(r.salida, /WI-AC-001: sin "Toca"/);
});

test('integrar sin sdd.config.json funciona como siempre', (t) => {
  const p = proyecto(t);
  verificar(p);
  const r = p.sdd('integrar', 'WI-AC-001');
  assert.ok(r.ok, r.salida);
  assert.doesNotMatch(r.salida, /puertas/);
  assert.match(readFileSync(join(p.dir, 'specs/work_items.done.md'), 'utf8'), /Estado: integrado/);
});

const conPuerta = (t) => {
  const p = proyecto(t);
  p.escribir('sdd.config.json', '{ "puertas": ["node scripts/puerta.mjs"] }');
  p.escribir('scripts/puerta.mjs', PUERTA);
  p.git('add', '-A');
  p.git('commit', '-qm', 'puerta');
  return p;
};

test('una puerta cerrada impide integrar sin crear commits; abierta, integra', (t) => {
  const p = conPuerta(t);
  verificar(p);
  const integracion = p.git('rev-parse', 'integration/x');
  const rama = p.git('rev-parse', 'HEAD');
  writeFileSync(join(p.dir, '.git/cerrada'), '');
  const no = p.sdd('integrar', 'WI-AC-001');
  assert.equal(no.ok, false);
  assert.match(no.salida, /PUERTA no superada[\s\S]*falta la revisión/);
  assert.equal(p.git('rev-parse', 'integration/x'), integracion);
  assert.equal(p.git('rev-parse', 'HEAD'), rama);
  rmSync(join(p.dir, '.git/cerrada'));
  const si = p.sdd('integrar', 'WI-AC-001');
  assert.ok(si.ok, si.salida);
  assert.match(si.salida, /puertas superadas/);
});

test('un Work Item no puede quitarse las puertas desde su rama', (t) => {
  const p = conPuerta(t);
  assert.ok(p.sdd('rama', 'WI-AC-001').ok);
  p.escribir('sdd.config.json', '{ "puertas": [] }');
  p.git('commit', '-qam', 'chore(WI-AC-001): quita puertas');
  verificar(p);
  writeFileSync(join(p.dir, '.git/cerrada'), '');
  const r = p.sdd('integrar', 'WI-AC-001');
  assert.equal(r.ok, false);
  assert.match(r.salida, /PUERTA no superada/);
});

test('en paralelo la puerta corre en el worktree del Work Item', (t) => {
  const p = conPuerta(t);
  const abierto = p.sdd('worktree', 'WI-AC-001', '--sin-deps');
  assert.ok(abierto.ok, abierto.salida);
  const wt = join(p.dir, '.worktrees/wi-ac-001');
  const en = (cmd, ...args) => {
    const r = spawnSync(cmd, args, { cwd: wt, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  };
  en(process.execPath, 'scripts/sdd.mjs', 'estado', 'WI-AC-001', 'en-progreso');
  en(process.execPath, 'scripts/sdd.mjs', 'estado', 'WI-AC-001', 'qa');
  writeFileSync(join(wt, 'codigo.txt'), 'x');
  en('git', 'add', '-A');
  en('git', 'commit', '-qm', 'feat(WI-AC-001): x');
  en(process.execPath, 'scripts/sdd.mjs', 'estado', 'WI-AC-001', 'verificado');
  const r = p.sdd('integrar', 'WI-AC-001');
  assert.ok(r.ok, r.salida);
  assert.match(r.salida, /puertas superadas/);
});

test('un sdd.config.json roto falla con un mensaje claro', (t) => {
  const p = proyecto(t);
  p.escribir('sdd.config.json', '{ puertas');
  const r = p.sdd('check');
  assert.equal(r.ok, false);
  assert.match(r.salida, /sdd\.config\.json no es JSON válido/);
});
