import html from '../../public/app.html?raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Participant } from '../lib/participants';

vi.mock('../lib/animation', () => ({
  alarm: vi.fn(() => vi.fn()),
  beep: vi.fn(),
  confetti: vi.fn(),
  prefersReducedMotion: () => true,
  spin: vi.fn(async () => {}),
}));
import { alarm, spin } from '../lib/animation';

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
let participants: Participant[];
async function draw() {
  el<HTMLButtonElement>('.go').click();
  await Promise.resolve();
}
function addGroup(name: string) {
  el<HTMLInputElement>('.group-name').value = name;
  el('.group-form').dispatchEvent(new Event('submit', { cancelable: true }));
}
function assign(name: string, group: string) {
  const card = el(`[data-group="${group}"]`);
  const checkbox = card.querySelector<HTMLInputElement>(`.transfer-options input[value="${name}"]`)!;
  checkbox.checked = true;
  checkbox.dispatchEvent(new Event('change', { bubbles: true }));
  card.querySelector<HTMLButtonElement>('.transfer-form button')!.click();
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  const template = document.createElement('template');
  template.innerHTML = html;
  document.body.replaceChildren(template.content.querySelector('main')!.cloneNode(true));
  participants = ['Ana', 'Bia', 'Caio'].map((name) => ({ id: name, name, key: name, isSelf: false, avatar: '' }));
  vi.stubGlobal('chrome', {
    storage: { local: { get: async () => ({ timer: { on: true, secs: 10 } }), set: vi.fn() } },
    tabs: { sendMessage: async () => ({ status: 'ready', source: 'people', participants }) },
  });
  vi.stubGlobal('confirm', () => true);
  // The app binds DOM and Chrome APIs at module load; each scenario needs fresh bindings.
  await import('./app');
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('winner timer controls', () => {
  it('freezes exact remaining time, resumes and resets to the original duration', async () => {
    await draw();
    await vi.advanceTimersByTimeAsync(3400);
    el('.t-pause').click();
    expect(el('.t-left').textContent).toBe('0:07');
    expect(el('.t-pause').textContent).toBe('Continuar');
    await vi.advanceTimersByTimeAsync(20000);
    expect(el('.t-left').textContent).toBe('0:07');
    el('.t-pause').click();
    await vi.advanceTimersByTimeAsync(6600);
    expect(el('.t-left').textContent).toBe('0:00');
    expect(el<HTMLButtonElement>('.t-pause').disabled).toBe(true);
    el('.t-reset').click();
    expect(el('.t-left').textContent).toBe('0:10');
    el('.t-pause').click();
    el('.t-reset').click();
    await vi.advanceTimersByTimeAsync(1000);
    expect(el('.t-left').textContent).toBe('0:09');
    el('.t-stop').click();
    expect(el('.timer').hidden).toBe(true);
  });

  it('silences the alarm on reset and starts a fresh timer for another winner', async () => {
    el<HTMLInputElement>('.o-snd').checked = true;
    await draw();
    await vi.advanceTimersByTimeAsync(10000);
    expect(alarm).toHaveBeenCalledTimes(1);
    const silence = vi.mocked(alarm).mock.results[0].value;
    el('.t-reset').click();
    expect(silence).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4000);
    await draw();
    expect(el('.t-left').textContent).toBe('0:10');
    el('.reset').click();
    expect(el('.timer').hidden).toBe(true);
  });
});

describe('ordered draw groups', () => {
  it('exhausts each group, skips excluded people and restarts without losing assignments', async () => {
    addGroup('Segundo');
    addGroup('Vazio');
    addGroup('Terceiro');
    assign('Bia', 'Segundo');
    assign('Caio', 'Terceiro');
    await draw();
    expect(el('.stage').textContent).toContain('Ana');
    expect(el('.group-status').textContent).toContain('Segundo');
    const checkbox = el<HTMLInputElement>('[data-group="Segundo"] .l-pool input[type=checkbox]');
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));
    await draw();
    expect(el('.stage').textContent).toContain('Caio');
    expect(el<HTMLButtonElement>('.go').disabled).toBe(true);
    el('.reset').click();
    expect(el('[data-group="Terceiro"] .l-pool').textContent).toContain('Caio');
    expect(el('.group-status').textContent).toContain('Geral');
    expect(el('[data-group="Segundo"] .l-off').textContent).toContain('Bia');
  });

  it('keeps multiple people in the current group before advancing', async () => {
    addGroup('Depois');
    assign('Caio', 'Depois');
    await draw();
    expect(vi.mocked(spin).mock.calls[0][1]).toEqual(['Ana', 'Bia']);
    await draw();
    expect(vi.mocked(spin).mock.calls[1][1]).toHaveLength(1);
    expect(vi.mocked(spin).mock.calls[1][1]).not.toContain('Caio');
    await draw();
    expect(el('.stage').textContent).toContain('Caio');
  });

  it('reorders groups and moves members back to Geral when removing a group', async () => {
    addGroup('Primeiro');
    assign('Bia', 'Primeiro');
    el<HTMLButtonElement>('button[aria-label="Antecipar grupo Primeiro"]').click();
    await draw();
    expect(el('.stage').textContent).toContain('Bia');
    el<HTMLButtonElement>('button[aria-label="Remover grupo Primeiro"]').click();
    expect(el('[data-group="Geral"] .l-done').textContent).toContain('Bia');
    expect(el('.l-done').textContent).toContain('Bia');
    participants = participants.map((p) => p.name === 'Bia' ? { ...p, id: 'rejoined' } : p);
    await vi.advanceTimersByTimeAsync(1000);
    expect(el('.l-done').textContent).toContain('Bia');
    expect(el('.l-pool').textContent).not.toContain('Bia');
  });

  it('moves people in bulk into group cards and preserves pending choices during polling', async () => {
    addGroup('Equipe');
    const card = el('[data-group="Equipe"]');
    const details = card.querySelector('details')!;
    details.open = true;
    const checkboxes = card.querySelectorAll<HTMLInputElement>('.transfer-options input');
    for (const checkbox of checkboxes) {
      checkbox.checked = checkbox.value !== 'Caio';
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(el('[data-group="Equipe"] details')).toBe(details);
    expect(details.open).toBe(true);
    card.querySelector<HTMLButtonElement>('.transfer-form button')!.click();
    expect(el('[data-group="Equipe"] .l-pool').textContent).toBe('AnaBia');
    expect(el('[data-group="Geral"] .l-pool').textContent).toBe('Caio');
    await draw();
    expect(el('[data-group="Geral"] .l-done').textContent).toContain('Caio');
    expect(el('.group-status').textContent).toContain('Equipe');
  });
});
