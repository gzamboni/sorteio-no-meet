import { alarm, beep, confetti, prefersReducedMotion, spin } from '../lib/animation';
import { eligible, pick, type HistoryEntry } from '../lib/draw';
import type { Participant, Snapshot } from '../lib/participants';

const STATUS_MSG: Record<string, string> = {
  'not-meeting': 'Esta aba do Meet não está em uma reunião.',
  lobby: 'Entre na reunião para sortear.',
  loading: 'Carregando a reunião…',
  unreadable:
    'Não consegui ler os participantes. Entre na reunião ou abra a lista "Pessoas"; se persistir, a interface do Meet pode ter mudado.',
};
const OFFLINE_MSG =
  'Não consegui falar com a aba do Meet. Ela foi fechada ou precisa ser recarregada (F5). Depois, feche e reabra esta janela.';

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const [status, stage, note, histBox, hist] = ['.status', '.stage', '.note', '.histbox', '.hist'].map((s) => $(s));
const [go, reset] = [$<HTMLButtonElement>('.go'), $<HTMLButtonElement>('.reset')];
const oSnd = $<HTMLInputElement>('.o-snd');
const oTimer = $<HTMLInputElement>('.o-timer');
const hms = [...document.querySelectorAll<HTMLInputElement>('.hms input')]; // HH, MM, SS
const [timerBox, tLeft] = [$('.timer'), $('.t-left')];
const tPause = $<HTMLButtonElement>('.t-pause');
const groupList = $('.groups');
const groupStatus = $('.group-status');
const groupName = $<HTMLInputElement>('.group-name');
const addGroup = $<HTMLButtonElement>('.add-group');
const storageStatus = $('.storage-status');
let settingsLoaded = false;
const groups = ['Geral'];
const membership = new Map<string, string>();
async function saveGroups() {
  try {
    await chrome.storage.local.set({ drawGroups: { order: [...groups], assignments: [...membership] } });
    storageStatus.textContent = '';
  } catch {
    storageStatus.textContent = 'Não foi possível salvar os grupos. A distribuição atual pode ser perdida ao fechar a janela.';
  }
}
const groupOf = (p: Participant) => membership.get(p.key) ?? 'Geral';
const drawPool = () => {
  const available = eligible(snap.participants, drawn, excluded);
  const next = groups.find((group) => available.some((p) => groupOf(p) === group));
  return available.filter((p) => groupOf(p) === next);
};

const tabId = Number(new URLSearchParams(location.search).get('tab'));
let snap: Snapshot = { status: 'loading', source: 'none', participants: [] };
let offline = false;
let busy = false;
let listsKey = '';
let winner: { id: string; name: string } | null = null;
// keyed by Participant.key: Meet gives a rejoining person a new id
const drawn = new Set<string>();
const excluded = new Set<string>(); // manually unchecked; remembered across sessions (chrome.storage.local)
const saveExcluded = () => chrome.storage.local.set({ excluded: [...excluded] });
const secs = () => Math.min(86399, Math.max(5, hms.reduce((t, el) => t * 60 + (Math.round(Number(el.value)) || 0), 0)));
const setSecs = (n: number) =>
  [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].forEach((v, i) => (hms[i].value = String(v).padStart(2, '0')));
const saveTimer = () => chrome.storage.local.set({ timer: { on: oTimer.checked, secs: secs() } });
oTimer.onchange = saveTimer;
for (const el of hms) {
  el.onfocus = () => el.select();
  el.onchange = () => {
    setSecs(secs()); // normalize: carry overflow, clamp to >= 5 s, pad
    saveTimer();
  };
}

let timerId: number | undefined;
let silence: (() => void) | undefined;
let timerTotal = 0;
let remaining = 0;
let deadline = 0;
let paused = false;
let lastSecond = -1;
function stopTimer() {
  clearInterval(timerId);
  silence?.(); // a new draw also cuts a ringing alarm
  silence = undefined;
  timerBox.hidden = true;
}
function tickTimer() {
  remaining = Math.max(0, deadline - Date.now());
  const left = Math.ceil(remaining / 1000);
  if (!remaining) clearInterval(timerId);
  tPause.disabled = !remaining;
  if (left === lastSecond) return;
  lastSecond = left;
  tLeft.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  timerBox.classList.toggle('low', left <= 5);
  if (oSnd.checked) {
    if (left > 0 && left <= 5) beep(1000, 30);
    if (!left) silence = alarm();
  }
}
function resumeTimer() {
  paused = false;
  tPause.textContent = 'Pausar';
  deadline = Date.now() + remaining;
  timerId = window.setInterval(tickTimer, 200);
  tickTimer();
}
function startTimer(total: number) {
  stopTimer();
  timerTotal = total;
  remaining = total * 1000;
  lastSecond = -1;
  timerBox.hidden = false;
  resumeTimer();
}
tPause.onclick = () => {
  if (paused) resumeTimer();
  else {
    tickTimer();
    if (!remaining) return;
    clearInterval(timerId);
    paused = true;
    tPause.textContent = 'Continuar';
  }
};
$('.t-reset').onclick = () => startTimer(timerTotal);
$('.t-stop').onclick = stopTimer;

chrome.storage.local.get(['excluded', 'timer', 'drawGroups']).then((r) => {
  if (r.drawGroups !== undefined) {
    const { order, assignments } = r.drawGroups;
    if (
      !Array.isArray(order) || !order.includes('Geral') || new Set(order).size !== order.length ||
      !order.every((name: unknown) => typeof name === 'string' && name.trim().length > 0 && name.length <= 60) ||
      !Array.isArray(assignments) || !assignments.every((entry: unknown) =>
        Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && order.includes(entry[1]))
    ) throw new Error('Invalid saved draw groups');
    groups.splice(0, groups.length, ...order);
    for (const [key, group] of assignments) membership.set(key, group);
  }
  for (const k of r.excluded ?? []) excluded.add(k);
  oTimer.checked = !!r.timer?.on;
  setSecs(r.timer?.secs ?? 60);
  settingsLoaded = true;
  render();
}).catch(() => {
  storageStatus.textContent = 'Não foi possível carregar as configurações salvas. Feche e reabra esta janela antes de editar os grupos.';
  render();
});
const history: HistoryEntry[] = []; // in memory only, by design

function renderGroups() {
  const locked = busy || !settingsLoaded;
  groupList.replaceChildren(...groups.map((group, index) => {
    const row = document.createElement('li');
    row.className = 'draw-group';
    row.dataset.group = group;
    const header = document.createElement('div');
    header.className = 'group-header';
    const name = document.createElement('h4');
    name.textContent = `${index + 1}. ${group}`;
    header.append(name);
    row.append(header);
    const action = (text: string, label: string, disabled: boolean, run: () => void) => {
      const button = document.createElement('button');
      button.textContent = text;
      button.setAttribute('aria-label', `${label} ${group}`);
      button.disabled = locked || disabled;
      button.onclick = run;
      header.append(button);
    };
    const move = (offset: number) => {
      [groups[index], groups[index + offset]] = [groups[index + offset], groups[index]];
      void saveGroups();
      render();
    };
    action('↑', 'Antecipar grupo', index === 0, () => move(-1));
    action('↓', 'Adiar grupo', index === groups.length - 1, () => move(1));
    action('Remover', 'Remover grupo', group === 'Geral', () => {
      groups.splice(index, 1);
      for (const [key, value] of membership) if (value === group) membership.delete(key);
      void saveGroups();
      render();
    });
    const members = snap.participants.filter((p) => groupOf(p) === group);
    for (const [i, title] of ['Não sorteados', 'Já sorteados', 'Desmarcados'].entries()) {
      const people = members.filter((p) => (excluded.has(p.key) ? 2 : drawn.has(p.key) ? 1 : 0) === i);
      const heading = document.createElement('h5');
      heading.textContent = `${title} (${people.length})`;
      const list = document.createElement('ul');
      list.className = `chips ${['l-pool', 'l-done', 'l-off'][i]}`;
      for (const p of people) {
        const item = document.createElement('li');
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = i !== 2;
        checkbox.disabled = locked;
        checkbox.onchange = () => {
          if (checkbox.checked) excluded.delete(p.key);
          else excluded.add(p.key);
          saveExcluded();
          render();
        };
        label.append(checkbox, p.name + (p.isSelf ? ' (você)' : ''));
        item.append(label);
        if (drawn.has(p.key)) {
          const reinclude = document.createElement('button');
          reinclude.className = 'reinclude';
          reinclude.textContent = 'Reincluir no sorteio';
          reinclude.setAttribute('aria-label', `Reincluir ${p.name} no sorteio`);
          reinclude.disabled = locked;
          reinclude.onclick = () => {
            drawn.delete(p.key);
            if (excluded.delete(p.key)) saveExcluded();
            render();
          };
          item.append(reinclude);
        }
        list.append(item);
      }
      row.append(heading, list);
    }
    const others = snap.participants.filter((p) => groupOf(p) !== group);
    if (others.length) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'Adicionar participantes';
      const form = document.createElement('form');
      form.className = 'transfer-form';
      const options = document.createElement('div');
      options.className = 'transfer-options';
      for (const p of others) {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = p.key;
        checkbox.disabled = locked;
        label.append(checkbox, p.name);
        options.append(label);
      }
      const move = document.createElement('button');
      move.type = 'submit';
      move.textContent = 'Mover selecionados';
      move.disabled = true;
      options.onchange = () => {
        move.disabled = locked || !options.querySelector('input:checked');
      };
      form.onsubmit = (event) => {
        event.preventDefault();
        if (locked) return;
        for (const checkbox of options.querySelectorAll<HTMLInputElement>('input:checked')) {
          membership.set(checkbox.value, group);
        }
        void saveGroups();
        render();
      };
      form.append(options, move);
      details.append(summary, form);
      row.append(details);
    }
    return row;
  }));
}
$('.group-form').onsubmit = (event) => {
  event.preventDefault();
  const name = groupName.value.trim();
  if (busy || !settingsLoaded || !name) return;
  if (groups.includes(name)) {
    groupName.setCustomValidity('Já existe um grupo com esse nome.');
    groupName.reportValidity();
    return;
  }
  groups.push(name);
  void saveGroups();
  groupName.value = '';
  render();
};
groupName.oninput = () => groupName.setCustomValidity('');

function render() {
  const ready = settingsLoaded && !offline && snap.status === 'ready';
  status.textContent = !settingsLoaded ? 'Carregando configurações…' : offline
    ? OFFLINE_MSG
    : ready
      ? `${snap.participants.length} participante(s) identificado(s)` +
        (snap.source === 'tiles' ? ' (só quem está visível na tela; abra "Pessoas" no Meet para a lista completa)' : '')
      : STATUS_MSG[snap.status];
  status.classList.toggle('err', offline || snap.status === 'unreadable');
  const pool = ready ? drawPool() : [];
  groupStatus.textContent = pool.length
    ? `Grupo atual: ${groupOf(pool[0])} (${pool.length} restante(s))`
    : 'Nenhum grupo com participantes disponíveis.';
  groupName.disabled = addGroup.disabled = busy || !settingsLoaded;
  go.disabled = busy || !pool.length;
  reset.disabled = busy || !settingsLoaded;
  go.textContent = winner ? 'Sortear novamente' : 'Sortear participante';
  if (ready && !pool.length && !busy) {
    note.textContent = 'Ninguém sobrando para sortear. Resete o sorteio ou remarque alguém.';
    note.hidden = false;
  } else if (winner && !busy && ready && !snap.participants.some((p) => p.id === winner!.id)) {
    note.textContent = `${winner.name} saiu da reunião. Sorteie novamente se quiser.`;
    note.hidden = false;
  } else note.hidden = true;
  // rebuild only on change: polling every second must not steal keyboard focus
  const state = (p: Participant) => (excluded.has(p.key) ? 2 : drawn.has(p.key) ? 1 : 0);
  const key = JSON.stringify([groups, busy, settingsLoaded, snap.participants.map((p) => [p.id, p.key, p.name, state(p), groupOf(p)])]);
  if (key !== listsKey) {
    listsKey = key;
    renderGroups();
  }
  histBox.hidden = !history.length;
  hist.replaceChildren(
    ...history.map((h) => {
      const li = document.createElement('li');
      const [a, b, c] = [0, 1, 2].map(() => document.createElement('span'));
      a.textContent = `#${h.n}`;
      b.textContent = h.name;
      c.className = 't';
      c.textContent = h.time.toLocaleTimeString();
      li.append(a, b, c);
      return li;
    }),
  );
}

function showWinner(p: Participant) {
  const face = document.createElement(p.avatar ? 'img' : 'div');
  face.className = 'photo';
  if (face instanceof HTMLImageElement) face.src = p.avatar;
  else face.textContent = p.name[0]?.toUpperCase() ?? '?';
  const name = document.createElement('span');
  name.className = 'tick';
  name.textContent = p.name;
  stage.replaceChildren(face, name);
}

go.onclick = async () => {
  const pool = drawPool();
  if (busy || !settingsLoaded || offline || snap.status !== 'ready' || !pool.length) return;
  const chosen = pick(pool); // decided before any animation
  stopTimer();
  busy = true;
  winner = null;
  stage.classList.remove('win');
  note.hidden = true;
  render();
  await spin(stage, pool.map((p) => p.name), chosen.name, {
    reduced: prefersReducedMotion(),
    onTick: oSnd.checked ? () => beep() : undefined,
  });
  busy = false;
  winner = chosen;
  drawn.add(chosen.key);
  history.unshift({ n: history.length + 1, name: chosen.name, time: new Date() });
  showWinner(chosen);
  if (oTimer.checked) startTimer(secs());
  stage.classList.add('win');
  if (!prefersReducedMotion()) {
    confetti(document.body);
    if (oSnd.checked) beep(880, 300);
  }
  render();
};

// keeps history; "limpar" handles that
reset.onclick = () => {
  if (busy || !confirm('Resetar o sorteio? Todos voltam a poder ser sorteados e o resultado atual é apagado (desmarcados continuam fora).')) return;
  drawn.clear();
  stopTimer();
  winner = null;
  stage.classList.remove('win');
  stage.textContent = 'Pronto para sortear';
  render();
};
$('.clear').onclick = () => {
  history.length = 0;
  render();
};

async function poll() {
  try {
    snap = await chrome.tabs.sendMessage(tabId, { type: 'getState' });
    offline = false;
  } catch {
    offline = true; // tab closed, not Meet, or loaded before install
  }
  render();
}
setInterval(poll, 1000);
poll();
