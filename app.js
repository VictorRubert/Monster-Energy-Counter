import { config } from './config.js';
import { variants, suggestFromText } from './catalog.js';
import { identifyBarcode, identifyVariant, lookupBarcode, prepareRecognition, readPrintedBarcode } from './recognition.js';
import { annualLeaderboard, cloudStore, demoStore, monthKey, monthTitle, todayKey } from './store.js';

const view = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const demo = !config.supabaseUrl && !config.supabaseKey;
let store;
let user;
let boardRequest = 0;
let dailyRequest = 0;
let managedSelection;
let recordMutating = false;
let renderedPeriod;
let photoRequest = 0;
let cameraStream;
let recognizedVariant = '';
const nativeCamera = window.MonsterCamera;
const androidApp = Boolean(nativeCamera || window.MonsterTextRecognition);
const mobileBrowser = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent)
  || (navigator.maxTouchPoints > 0 && (/Macintosh/i.test(navigator.userAgent) || matchMedia('(pointer: coarse) and (hover: none)').matches));
const apkRepository = 'VictorRubert/Monster-Energy-Counter';
const apkBranch = 'android-downloads';
let nativeScanTimeout;
let failedScans = 0;
let lastFailedScan = 0;

let pendingSave;
let saving = false;
let toastTimer;

const number = new Intl.NumberFormat('pt-BR');
const names = new Intl.Collator('pt-BR', { sensitivity: 'base' });
const recordTime = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'medium', timeZone: 'America/Sao_Paulo' });
const recordDay = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });
const demoLabel = demo ? 'Demonstração' : '';

function message(node, value) {
  node.hidden = !value;
  node.textContent = value || '';
}

function notify(value) {
  message(view.toast, value);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => message(view.toast, ''), 4800);
}

async function downloadLatestApk() {
  const button = view['download-button'];
  if (button.hidden || button.disabled) return;
  button.disabled = true;
  button.textContent = 'Buscando APK…';
  try {
    const response = await fetch(`https://api.github.com/repos/${apkRepository}/contents?ref=${apkBranch}`);
    if (!response.ok) throw new Error('Catálogo de APKs indisponível');
    const files = await response.json();
    const apks = files.flatMap(file => {
      const match = /^contador-de-monster-(\d+\.\d+\.\d+)(-previa)?\.apk$/.exec(file.name);
      return file.type === 'file' && match ? [{ name: file.name, version: match[1], preview: Boolean(match[2]) }] : [];
    });
    apks.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }) || Number(a.preview) - Number(b.preview));
    const latest = apks[0];
    if (!latest) throw new Error('Nenhum APK disponível');
    if (button.hidden) return;
    const link = document.createElement('a');
    link.href = `https://raw.githubusercontent.com/${apkRepository}/${apkBranch}/${latest.name}`;
    link.download = latest.name;
    link.click();
  } catch {
    notify('Não foi possível buscar o APK. Tente novamente em instantes.');
  } finally {
    button.disabled = false;
    button.textContent = 'Download';
  }
}

function startLoading() {
  view['app-screen'].inert = true;
  view['app-screen'].classList.remove('is-ready');
  view['boot-screen'].hidden = false;
}

async function revealScreen() {
  const images = [...view['app-screen'].querySelectorAll('img')].filter(image => !image.closest('[hidden]'));
  await Promise.allSettled([document.fonts.ready, ...images.map(image => image.decode())]);
  view['app-screen'].inert = false;
  view['app-screen'].classList.add('is-ready');
  view['boot-screen'].hidden = true;
}

function setSession(profile) {
  user = profile;
  view.dashboard.hidden = !user;
  view.locked.hidden = Boolean(user);
  view['main-nav'].hidden = !user;
  view['start-manual'].hidden = androidApp;
  message(view['mode-label'], demoLabel);
  view['auth-button'].hidden = !user;
  view['account-button'].hidden = !user || demo;
  view['download-button'].hidden = !user || androidApp || mobileBrowser;
  view['auth-button'].textContent = 'Sair';
  if (user) return refreshDashboard();
  else {
    boardRequest++;
    dailyRequest++;
    renderedPeriod = null;
    view.scores.replaceChildren();
    view['score-table'].hidden = true;
    view['metrics-content'].hidden = true;
    view['metrics-days'].replaceChildren();
    view['metrics-flavors'].replaceChildren();
    view['daily-entries'].replaceChildren();
    view['daily-entries'].hidden = true;
    for (const id of ['my-total', 'my-rank', 'team-total', 'metrics-total', 'metrics-people', 'metrics-difference']) {
      view[id].textContent = '—';
    }
    for (const id of ['winner', 'board-message', 'metrics-status', 'metrics-period', 'daily-summary', 'daily-status', 'toast']) {
      message(view[id], '');
    }
    if (view['account-dialog'].open) view['account-dialog'].close();
    if (view['scan-dialog'].open) view['scan-dialog'].close();
    if (view['manage-records'].open) view['manage-records'].close();
    stopCamera();
  }
}

function updatePeriod() {
  const current = monthKey();
  const lastMaximum = view.month.max;
  view.month.max = current;
  if (!view.month.value || view.month.value === lastMaximum && current !== lastMaximum) {
    view.month.value = current;
  }
  const year = current.slice(0, 4);
  const yearInput = view['ranking-year'];
  if (!yearInput.max) yearInput.value = year;
  yearInput.max = year;
  return current;
}

function rankRows(rows) {
  let place = 0;
  const ordered = [...rows].sort((a, b) => b.total - a.total || names.compare(a.name, b.name) || a.id.localeCompare(b.id));
  return ordered.map((row, index) => {
    if (index === 0 || row.total !== ordered[index - 1].total) place = index + 1;
    return { ...row, place: row.total ? place : null };
  });
}

function initials(name) {
  return name.trim().split(/\s+/u).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase('pt-BR');
}

function isAvatar(image) {
  return /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image ?? '');
}

function drawRows(rows) {
  const fragment = document.createDocumentFragment();
  for (const row of rows) {
    const node = view['score-row'].content.cloneNode(true);
    node.querySelector('tr').classList.toggle('mine', row.id === user.id);
    node.querySelector('.rank-cell').textContent = row.place ? `${row.place}º` : '—';
    const badge = node.querySelector('.avatar');
    const avatar = row.avatar ?? (row.id === user.id ? user.avatar : null);
    if (isAvatar(avatar)) {
      const photo = document.createElement('img');
      photo.alt = '';
      photo.addEventListener('error', () => { badge.textContent = initials(row.name); }, { once: true });
      photo.src = avatar;
      badge.append(photo);
    } else {
      badge.textContent = initials(row.name);
    }
    node.querySelector('.person-name').textContent = row.name;
    node.querySelector('.you').hidden = row.id !== user.id;
    node.querySelector('.count-cell').textContent = number.format(row.total);
    fragment.append(node);
  }
  view.scores.replaceChildren(fragment);
  view['score-table'].hidden = !rows.length;
}

function sessionRevoked(error) {
  if (!['42501', 'PGRST301', 'PGRST303'].includes(error?.code)) return false;
  setSession(null);
  notify('Acesso encerrado. Entre novamente com uma conta ativa.');
  return true;
}

async function updateDailyRecords() {
  if (!user) return;
  const request = ++dailyRequest;
  const dateInput = view['daily-date'];
  const today = todayKey();
  if (!dateInput.max || dateInput.value === dateInput.max) dateInput.value = today;
  dateInput.max = today;
  const day = dateInput.value;
  const entries = view['daily-entries'];
  const status = view['daily-status'];
  const summary = view['daily-summary'];
  entries.hidden = true;
  entries.replaceChildren();
  message(summary, '');
  if (!dateInput.validity.valid) {
    message(status, 'Escolha uma data até hoje.');
    return;
  }
  message(status, 'Carregando os registros…');
  try {
    const rows = await store.dailyRecords(day);
    if (request !== dailyRequest) return;
    const people = new Map();
    for (const row of rows) {
      if (!people.has(row.member_id)) people.set(row.member_id, { id: row.member_id, name: row.name, total: 0, variants: [] });
      const person = people.get(row.member_id);
      person.total += Number(row.total);
      person.variants.push(row);
    }
    const ordered = [...people.values()].sort((a, b) => b.total - a.total || names.compare(a.name, b.name));
    const fragment = document.createDocumentFragment();
    let total = 0;
    for (const person of ordered) {
      total += person.total;
      const entry = document.createElement('li');
      const identity = document.createElement('div');
      identity.className = 'person';
      const badge = document.createElement('span');
      badge.className = 'avatar';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = initials(person.name);
      const name = document.createElement('strong');
      name.textContent = person.name;
      identity.append(badge, name);
      const variantsLine = document.createElement('p');
      variantsLine.className = 'daily-variants';
      const breakdown = person.variants.sort((a, b) => b.total - a.total || names.compare(a.variant, b.variant));
      variantsLine.textContent = breakdown.map(row => `${number.format(row.total)} ${variants[row.variant] ?? row.variant}`).join(' + ');
      const count = document.createElement('strong');
      count.className = 'daily-total';
      count.textContent = `${number.format(person.total)} ${person.total === 1 ? 'lata' : 'latas'}`;
      const actions = document.createElement('div');
      actions.className = 'daily-entry-actions';
      actions.append(count);
      if (user.is_admin && !demo) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'outline';
        button.textContent = 'Gerenciar';
        button.setAttribute('aria-label', `Gerenciar registros de ${person.name}`);
        button.addEventListener('click', () => openManagedRecords(person, day));
        actions.append(button);
      }
      entry.append(identity, variantsLine, actions);
      fragment.append(entry);
    }
    entries.append(fragment);
    entries.hidden = !ordered.length;
    message(summary, ordered.length ? `${number.format(total)} ${total === 1 ? 'lata' : 'latas'} · ${number.format(ordered.length)} ${ordered.length === 1 ? 'pessoa' : 'pessoas'}` : '');
    message(status, ordered.length ? '' : 'Nenhuma lata registrada nesta data.');
  } catch (error) {
    if (request !== dailyRequest || sessionRevoked(error)) return;
    message(status, error?.code === 'PGRST202' ? 'Os registros do dia ainda precisam ser ativados no Supabase.'
      : 'Não foi possível carregar os registros desta data.');
  }
}

function refreshDashboard() {
  return Promise.all([updateBoard(), updateDailyRecords()]);
}

function openManagedRecords(person, day) {
  if (!user?.is_admin || recordMutating) return;
  managedSelection = { person, day, user };
  view['manage-details'].textContent = `${person.name} · ${recordDay.format(new Date(`${day}T00:00:00Z`))}`;
  view['manage-records'].showModal();
  loadManagedRecords(managedSelection);
}

function manageError(error) {
  if (error?.code === 'PGRST202') return 'Ative a migração de gerenciamento no Supabase para editar ou excluir.';
  if (error?.code === '42501') return 'Sua conta não tem permissão para gerenciar registros.';
  return 'Não foi possível concluir a operação. Tente novamente.';
}

async function loadManagedRecords(selection, notice = '') {
  const list = view['manage-list'];
  const status = view['manage-status'];
  list.replaceChildren();
  message(status, 'Carregando os registros…');
  try {
    const records = await store.adminDailyEntries(selection.day, selection.person.id);
    if (managedSelection !== selection || !view['manage-records'].open) return;
    for (const record of records) {
      const node = view['manage-row'].content.cloneNode(true);
      const form = node.querySelector('form');
      const time = recordTime.format(new Date(record.created_at));
      node.querySelector('.manage-time').textContent = time;
      const variant = node.querySelector('select');
      const save = node.querySelector('button[type="submit"]');
      const remove = node.querySelector('.delete-record');
      if (!Object.hasOwn(variants, record.variant)) variant.add(new Option(record.variant, record.variant));
      variant.value = record.variant;
      variant.addEventListener('change', () => { save.disabled = variant.value === record.variant; });
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (Object.hasOwn(variants, variant.value) && record.variant !== variant.value) {
          changeManagedRecord(selection, record, variant.value);
        }
      });
      remove.addEventListener('click', () => {
        if (window.confirm(`Excluir uma lata de ${variants[record.variant] ?? record.variant}, registrada por ${selection.person.name} às ${time}?`)) {
          changeManagedRecord(selection, record, null);
        }
      });
      list.append(node);
    }
    message(status, [notice, records.length ? '' : 'Nenhuma lata registrada por esta pessoa nesta data.'].filter(Boolean).join(' '));
  } catch (error) {
    if (managedSelection === selection && view['manage-records'].open) message(status, manageError(error));
  }
}

async function changeManagedRecord(selection, record, replacement) {
  if (recordMutating || managedSelection !== selection || user !== selection.user || !user?.is_admin) return;
  recordMutating = true;
  view['manage-list'].disabled = true;
  view['manage-close'].disabled = true;
  message(view['manage-status'], 'Salvando…');
  try {
    await store.changeRecord(record, replacement);
    if (user !== selection.user) return;
    await Promise.all([refreshDashboard(), loadManagedRecords(selection, replacement === null ? 'Registro excluído.' : 'Variante atualizada.')]);
  } catch (error) {
    if (managedSelection !== selection || !view['manage-records'].open) return;
    if (error?.code === '40001') {
      await Promise.all([refreshDashboard(), loadManagedRecords(selection, 'O registro foi alterado em outra sessão.')]);
    } else {
      message(view['manage-status'], manageError(error));
    }
  } finally {
    recordMutating = false;
    view['manage-list'].disabled = false;
    view['manage-close'].disabled = false;
  }
}

async function updateMetrics(month, current, request) {
  view['metrics-content'].hidden = true;
  message(view['metrics-period'], monthTitle(month));
  message(view['metrics-status'], 'Carregando as métricas…');
  try {
    const data = await store.metrics(month);
    if (request !== boardRequest) return;
    view['metrics-total'].textContent = number.format(data.total);
    view['metrics-people'].textContent = number.format(data.people);
    const change = data.previous === null ? null : data.total - data.previous;
    view['metrics-difference'].textContent = change === null ? '—' : `${change > 0 ? '+' : ''}${number.format(change)} latas`;
    view['metrics-previous'].textContent = data.previous === null ? 'Histórico diário incompleto'
      : `${number.format(data.previous)} no ${month === current ? 'mesmo intervalo do mês anterior' : 'mês anterior'}`;

    const days = new Map(data.days.map(row => [Number(row.day.slice(-2)), row.total]));
    const monthEnd = new Date(`${month}-01T00:00:00Z`);
    monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
    const dayCount = month === current ? Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Sao_Paulo', day: 'numeric',
    }).format(new Date())) : monthEnd.getUTCDate();
    const peak = Math.max(1, ...days.values());
    view['metrics-days'].replaceChildren(...Array.from({ length: dayCount }, (_, index) => {
      const day = index + 1;
      const amount = days.get(day) ?? 0;
      const bar = document.createElement('li');
      bar.title = `Dia ${day} · ${number.format(amount)} latas`;
      bar.setAttribute('aria-label', bar.title);
      bar.style.setProperty('--amount', `${amount / peak * 100}%`);
      const label = document.createElement('span');
      label.textContent = day === 1 || day % 5 === 0 || day === dayCount ? String(day) : '';
      bar.append(label);
      return bar;
    }));
    const dated = [...days.values()].reduce((sum, amount) => sum + amount, 0);
    message(view['metrics-day-note'], dated < data.total ? 'Os registros locais antigos não têm data por dia.' : '');

    const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
    view['metrics-flavors'].replaceChildren(...[...data.flavors].sort((a, b) => b.total - a.total).map(row => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      const count = document.createElement('strong');
      name.textContent = Object.hasOwn(variants, row.variant) ? variants[row.variant] : row.variant;
      count.textContent = `${number.format(row.total)} · ${percent.format(row.total / data.total)}`;
      item.append(name, count);
      return item;
    }));
    message(view['metrics-status'], data.total ? '' : 'Nenhum registro no mês selecionado.');
    view['metrics-content'].hidden = false;
  } catch (error) {
    if (request === boardRequest && !sessionRevoked(error)) {
      message(view['metrics-status'], 'Não foi possível carregar as métricas do setor.');
    }
  }
}

async function updateBoard() {
  if (!user) return;
  const request = ++boardRequest;
  const current = updatePeriod();
  const annual = view['ranking-period'].value === 'year';
  const currentYear = current.slice(0, 4);
  const month = view.month.value;
  const year = view['ranking-year'].value.padStart(4, '0');
  const valid = annual ? /^\d{4}$/.test(year) && year >= '0001' && year <= currentYear
    : /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month >= '0001-01' && month <= current;
  const period = annual ? year : month;
  view['month-field'].hidden = annual;
  view['year-field'].hidden = !annual;
  view['ranking-heading'].textContent = annual ? 'Ranking anual' : 'Ranking mensal';
  view['ranking-summary'].setAttribute('aria-label', annual ? 'Resumo do ano' : 'Resumo do mês');
  view['hero-month'].textContent = annual && valid ? `Ano ${Number(year)}` : monthTitle(current);
  if (!valid) {
    renderedPeriod = null;
    message(view['ranking-description'], '');
    message(view['board-message'], annual ? `Escolha um ano até ${currentYear}.` : 'Escolha um mês até o atual (AAAA-MM).');
    view['score-table'].hidden = true;
    message(view.winner, '');
    if (annual) {
      for (const id of ['my-total', 'my-rank', 'team-total']) view[id].textContent = '—';
      return updateMetrics(current, current, request);
    }
    view['metrics-content'].hidden = true;
    message(view['metrics-period'], '');
    message(view['metrics-status'], 'Selecione um mês válido no ranking.');
    return;
  }
  if (period !== renderedPeriod) {
    renderedPeriod = null;
    message(view['ranking-description'], annual ? String(Number(year)) : monthTitle(month));
    message(view['board-message'], 'Carregando o placar…');
    message(view.winner, '');
    view['score-table'].hidden = true;
  }
  const metricsRequest = updateMetrics(annual ? current : month, current, request);
  try {
    const activeRequest = annual ? annualLeaderboard(store, year, current) : store.leaderboard(null, month === current);
    const selectedRequest = annual || month === current ? activeRequest : store.leaderboard(month);
    const [active, selected] = await Promise.all([activeRequest, selectedRequest]);
    if (request !== boardRequest) return;
    const activeRows = rankRows(active);
    const self = activeRows.find(row => row.id === user.id);
    view['my-total'].textContent = number.format(self?.total ?? 0);
    view['my-rank'].textContent = self?.place ? `${self.place}º` : '—';
    view['team-total'].textContent = number.format(activeRows.reduce((sum, row) => sum + row.total, 0));
    const rows = rankRows(selected);
    const leaders = rows.filter(row => row.place === 1);
    message(view.winner, '');
    if (period < (annual ? currentYear : current) && leaders.length) {
      const winners = new Intl.ListFormat('pt-BR').format(leaders.map(row => row.name));
      message(view.winner, leaders.length === 1 ? `Vencedor do ${annual ? 'ano' : 'mês'}: ${winners}` : `Empate em primeiro lugar: ${winners}`);
    }
    drawRows(leaders.length ? rows : []);
    message(view['board-message'], leaders.length ? '' : `Ainda não há latas registradas neste ${annual ? 'ano' : 'mês'}.`);
    renderedPeriod = period;
  } catch (error) {
    if (request === boardRequest && !sessionRevoked(error)) {
      message(view['board-message'], renderedPeriod ? 'Não foi possível atualizar o placar.' : 'Não foi possível carregar o ranking. Tente novamente em instantes.');
    }
  } finally {
    await metricsRequest;
  }
}

function openLogin() {
  view['login-form'].reset();
  message(view['login-error'], '');
  message(view['login-help'], demo ? 'Entre com a conta de demonstração para explorar dados fictícios.' : 'Use o e-mail e a senha cadastrados para sua conta do setor.');
  view['login-dialog'].showModal();
}

function openScan(manual = false) {
  if (!user) return;
  if (!manual) prepareRecognition();
  view['scan-form'].reset();
  failedScans = 0;
  lastFailedScan = 0;
  pendingSave = null;
  recognizedVariant = '';
  view.camera.disabled = false;
  view.camera.hidden = false;
  view.camera.textContent = 'Abrir câmera';
  view.save.hidden = true;
  view.save.disabled = true;
  view.save.textContent = 'Confirmar e salvar 1 lata';
  view['photo-preview'].hidden = true;
  view['scan-title'].textContent = 'Registrar lata';
  view['scan-instruction'].hidden = false;
  view['scan-manual'].hidden = true;
  view['variant-field'].hidden = true;
  view.variant.disabled = true;
  message(view['save-error'], '');
  message(view['scan-status'], '');
  view['scan-dialog'].showModal();
  if (manual) chooseVariant();
}

function chooseVariant() {
  if (saving || pendingSave || (androidApp && failedScans < 4)) return;
  photoRequest++;
  clearTimeout(nativeScanTimeout);
  stopCamera();
  recognizedVariant = '';
  view.camera.hidden = true;
  view['scan-manual'].hidden = true;
  view['photo-preview'].hidden = true;
  view['photo-preview'].removeAttribute('src');
  view['scan-instruction'].hidden = true;
  view['scan-title'].textContent = 'Escolher variante';
  view['variant-field'].hidden = false;
  view.variant.disabled = false;
  view.variant.value = '';
  view.save.hidden = false;
  view.save.disabled = true;
  message(view['scan-status'], '');
  view.variant.focus();
}

function stopCamera() {
  cameraStream?.getTracks().forEach(track => track.stop());
  cameraStream = null;
  view['camera-preview'].srcObject = null;
  view['camera-frame'].hidden = true;
  view['take-photo'].hidden = true;
}

async function startCamera() {
  if (!user || !view['scan-dialog'].open) return;
  const request = ++photoRequest;
  const video = view['camera-preview'];
  recognizedVariant = '';
  view['scan-manual'].hidden = true;
  view.save.hidden = true;
  view.save.disabled = true;
  view.camera.disabled = true;
  message(view['scan-status'], 'Abrindo a câmera…');
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Unsupported camera');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    if (!view['scan-dialog'].open || request !== photoRequest || document.hidden) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    cameraStream = stream;
    const [track] = stream.getVideoTracks();
    if (track?.getCapabilities?.().focusMode?.includes('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    video.srcObject = stream;
    view['camera-frame'].hidden = false;
    await video.play();
    if (request !== photoRequest || !view['scan-dialog'].open) return;
    view['photo-preview'].hidden = true;
    view['photo-preview'].removeAttribute('src');
    view.camera.hidden = true;
    view['take-photo'].hidden = false;
    message(view['scan-status'], '');
  } catch (error) {
    if (request !== photoRequest) return;
    stopCamera();
    message(view['scan-status'], error.name === 'NotAllowedError'
      ? 'Permita o acesso à câmera para tirar a foto.'
      : 'Câmera indisponível. Verifique se outro app está usando a câmera e tente novamente.');
  } finally {
    if (request === photoRequest) view.camera.disabled = false;
  }
}

function centerCapture(source, sourceWidth, sourceHeight, width, height) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const shot = document.createElement('canvas');
  shot.width = Math.round(width * scale);
  shot.height = Math.round(height * scale);
  shot.getContext('2d').drawImage(source, (sourceWidth - width) / 2, (sourceHeight - height) / 2,
    width, height, 0, 0, shot.width, shot.height);
  return shot;
}

async function browserStill(track, sourceWidth, sourceHeight, width, height, wideWidth) {
  if (typeof window.ImageCapture !== 'function') return null;
  let timer;
  try {
    const camera = new window.ImageCapture(track);
    const picture = await Promise.race([
      camera.takePhoto(),
      new Promise(resolve => { timer = setTimeout(resolve, 1200); }),
    ]);
    if (!picture) return null;
    const bitmap = await createImageBitmap(picture);
    try {
      const scale = Math.min(bitmap.width / sourceWidth, bitmap.height / sourceHeight);
      if (scale < 1) return null;
      return {
        main: centerCapture(bitmap, bitmap.width, bitmap.height, width * scale, height * scale),
        wide: centerCapture(bitmap, bitmap.width, bitmap.height, wideWidth * scale, height * scale),
      };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function takePhoto() {
  const video = view['camera-preview'];
  if (!cameraStream || view['take-photo'].disabled || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

  const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
  const scale = Math.max(clientWidth / videoWidth, clientHeight / videoHeight);
  // Keep a margin around the guide so the lid and label survive capture.
  const width = clientWidth * (nativeCamera ? .62 : .74) / scale;
  const height = clientHeight * .94 / scale;
  if (!width || !height) return;
  const request = ++photoRequest;
  const videoShot = centerCapture(video, videoWidth, videoHeight, width, height);
  const wideWidth = clientWidth / scale;
  const videoWide = nativeCamera ? null : centerCapture(video, videoWidth, videoHeight, wideWidth, height);
  view['take-photo'].disabled = true;
  message(view['scan-status'], 'Capturando a foto…');
  const still = nativeCamera ? null : await browserStill(cameraStream.getVideoTracks()[0], videoWidth, videoHeight, width, height, wideWidth);
  view['take-photo'].disabled = false;
  if (request !== photoRequest || !view['scan-dialog'].open) return;
  const shot = still?.main ?? videoShot;
  const preview = view['photo-preview'];
  preview.src = shot.toDataURL('image/jpeg', .85);
  preview.hidden = false;

  stopCamera();
  view.camera.hidden = false;
  view.camera.textContent = 'Tirar outra foto';
  message(view['scan-status'], 'Lendo o nome e o código de barras…');
  if (typeof nativeCamera?.analyze === 'function') {
    view.camera.disabled = true;
    clearTimeout(nativeScanTimeout);
    nativeScanTimeout = setTimeout(async () => {
      if (request !== photoRequest || !view['scan-dialog'].open) return;
      view.camera.disabled = false;
      if (recognizedVariant) return;
      const variant = await identifyVariant(shot, '');
      if (!recognizedVariant) showRecognition(request, variant);
    }, 8500);
    try {
      nativeCamera.analyze(request, shot.toDataURL('image/jpeg', .94));
      return;
    } catch {
      clearTimeout(nativeScanTimeout);
      view.camera.disabled = false;
    }
  }
  const wideFrames = [still?.wide, videoWide].filter(Boolean);
  const barcode = await identifyBarcode(shot, ...wideFrames).catch(() => '');
  if (request !== photoRequest) return;
  const variant = barcode || await identifyVariant(shot);
  if (request !== photoRequest) return;
  if (variant) {
    showRecognition(request, variant);
    return;
  }
  message(view['scan-status'], 'Tentando ler os números impressos junto ao código…');
  showRecognition(request, await readPrintedBarcode(shot).catch(() => ''));
}

function showRecognition(request, suggestion, barcode) {
  if (request !== photoRequest || pendingSave || !view['scan-dialog'].open) return;
  if (suggestion && Object.hasOwn(variants, suggestion)) {
    recognizedVariant = suggestion;
    view['scan-manual'].hidden = true;
    view.save.hidden = false;
    view.save.disabled = false;
    message(view['scan-status'], `Variante identificada: ${variants[suggestion]}. Confira antes de salvar.`);
  } else {
    if (recognizedVariant || request === lastFailedScan) return;
    lastFailedScan = request;
    if (androidApp) {
      failedScans++;
      view['scan-manual'].hidden = failedScans < 4;
      if (failedScans >= 4) {
        message(view['scan-status'], 'A leitura falhou. Tente outra foto ou escolha a variante.');
        return;
      }
    }
    message(view['scan-status'], barcode
      ? `Li o código ${barcode}, mas não encontrei a variante. Tente fotografar o rótulo de frente.`
      : 'Não consegui identificar a lata. Mostre o nome da variante (como ZERO ULTRA na borda da lata branca) ou vire a lata para o código de barras.');
  }
}

async function identifyNativeCapture(event) {
  const { id, stage, value, text } = event.data ?? {};
  if (id !== photoRequest || !view['scan-dialog'].open) return;

  if (stage === 'text') {
    const variant = text && suggestFromText(text);
    if (variant && variant !== 'zero-sugar') showRecognition(id, variant, value);
    return;
  }

  clearTimeout(nativeScanTimeout);
  view.camera.disabled = false;
  if (stage === 'error') {
    if (value === 'camera_busy') {
      message(view['scan-status'], 'A análise anterior ainda está terminando. Tente outra foto.');
    } else {
      showRecognition(id, '');
    }
    return;
  }
  if (recognizedVariant) return;
  if (stage !== 'result') return;

  let variant = value ? await lookupBarcode(value).catch(() => '') : '';
  if (!variant && id === photoRequest) {
    const preview = view['photo-preview'];
    try {
      await preview.decode();
      const frame = document.createElement('canvas');
      frame.width = preview.naturalWidth;
      frame.height = preview.naturalHeight;
      frame.getContext('2d').drawImage(preview, 0, 0);
      variant = await identifyVariant(frame, text || '');
    } catch {
      variant = '';
    }
  }
  showRecognition(id, variant, value);
}
window.addEventListener('monster-camera', identifyNativeCapture);

function pauseCamera() {
  photoRequest++;
  stopCamera();
  view.camera.hidden = false;
  view.camera.disabled = false;
  message(view['scan-status'], '');
}

for (const filter of [view.month, view['ranking-period'], view['ranking-year']]) {
  filter.addEventListener('change', updateBoard);
}
view['daily-date'].addEventListener('change', updateDailyRecords);
window.addEventListener('focus', () => {
  if (user && !document.hidden && view['boot-screen'].hidden) refreshDashboard();
});
setInterval(() => {
  if (user && !document.hidden && view['boot-screen'].hidden) refreshDashboard();
}, 60000);
window.addEventListener('storage', event => {
  if (demo && user && event.key === 'contador-monster:demo:v1') refreshDashboard();
});
view['start-login'].addEventListener('click', openLogin);
view['download-button'].addEventListener('click', downloadLatestApk);
function showAvatar(image) {
  const preview = view['account-avatar'];
  preview.hidden = !isAvatar(image);
  view['profile-initials'].hidden = !preview.hidden;
  if (preview.hidden) preview.removeAttribute('src');
  else preview.src = image;
}

view['account-button'].addEventListener('click', () => {
  if (!user || demo) return;
  view['profile-display-name'].textContent = user.name;
  view['profile-initials'].textContent = initials(user.name);
  view['profile-role'].hidden = !user.is_admin;
  view['member-form'].hidden = !user.is_admin;
  const changePhoto = view['change-photo'];
  changePhoto.disabled = !user.accountReady || changePhoto.getAttribute('aria-busy') === 'true';
  view['photo-help'].textContent = user.accountReady
    ? 'Clique na imagem para alterar · JPG, PNG ou WebP, até 5 MB'
    : 'A troca de foto ainda não está disponível.';
  showAvatar(user.avatar);
  message(view['account-status'], '');
  view['account-dialog'].showModal();
});
view['account-dialog'].addEventListener('close', () => {
  for (const id of ['password-form', 'member-form']) view[id].reset();
  view['profile-photo'].value = '';
});

function accountAction(event, action, success) {
  event.preventDefault();
  return saveAccountChange(event.currentTarget.querySelector('button[type=submit]'), action, success);
}

async function saveAccountChange(button, action, success) {
  const profile = user;
  if (!profile || demo) return;
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  message(view['account-status'], 'Salvando…');
  try {
    await action(profile);
    if (user === profile && view['account-dialog'].open) {
      button.form?.reset();
      message(view['account-status'], success);
    }
  } catch (error) {
    if (user === profile && view['account-dialog'].open) message(view['account-status'], error.message || 'Não foi possível salvar.');
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = button === view['change-photo'] && !user?.accountReady;
  }
}

view['password-form'].addEventListener('submit', event => accountAction(event, profile => {
  const password = view['new-password'].value;
  if (password !== view['repeat-password'].value) throw new Error('As duas novas senhas precisam ser iguais.');
  return store.changePassword(profile.email, view['current-password'].value, password);
}, 'Senha atualizada.'));

view['member-form'].addEventListener('submit', event => accountAction(event, profile => {
  if (!profile.is_admin) throw new Error('Somente administradores podem criar contas.');
  return store.createMember({
    name: view['member-name'].value, email: view['member-email'].value, password: view['member-password'].value,
  });
}, 'Conta criada e liberada para o setor.'));

view['change-photo'].addEventListener('click', () => view['profile-photo'].click());
view['profile-photo'].addEventListener('change', event => {
  const input = event.currentTarget;
  const file = input.files?.[0];
  input.value = '';
  if (file) saveAccountChange(view['change-photo'], profile => saveProfilePhoto(profile, file), 'Foto de perfil atualizada.');
});

async function saveProfilePhoto(profile, file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('Escolha uma foto de até 5 MB.');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Escolha uma imagem JPG, PNG ou WebP.');
  const source = URL.createObjectURL(file);
  let encoded;
  try {
    const photo = new Image();
    photo.src = source;
    await photo.decode();
    const size = Math.min(photo.naturalWidth, photo.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 192, 192);
    ctx.drawImage(photo, (photo.naturalWidth - size) / 2, (photo.naturalHeight - size) / 2, size, size, 0, 0, 192, 192);
    encoded = canvas.toDataURL('image/jpeg', .78);
  } catch {
    throw new Error('Não foi possível abrir essa foto. Tente uma imagem JPG, PNG ou WebP.');
  } finally {
    URL.revokeObjectURL(source);
  }
  if (user !== profile) return;
  await store.saveAvatar(encoded);
  if (user === profile) {
    profile.avatar = encoded;
    showAvatar(encoded);
    updateBoard();
  }
}

view['auth-button'].addEventListener('click', async () => {
  if (!user) return;
  try {
    await store.signOut();
    setSession(null);
  } catch {
    notify('Não foi possível sair. Tente novamente.');
  }
});
view['start-scan'].addEventListener('click', () => openScan());
view['start-manual'].addEventListener('click', () => openScan(true));
view['scan-manual'].addEventListener('click', chooseVariant);
for (const [id, name] of Object.entries(variants)) view.variant.add(new Option(name, id));
const manageVariant = view['manage-row'].content.querySelector('select');
for (const option of Array.from(view.variant.options).slice(1)) manageVariant.add(option.cloneNode(true));
view['manage-records'].addEventListener('cancel', event => {
  if (recordMutating) event.preventDefault();
});
view['manage-records'].addEventListener('close', () => {
  managedSelection = null;
  view['manage-list'].replaceChildren();
});
view.variant.addEventListener('change', () => {
  if (view.variant.disabled || pendingSave) return;
  recognizedVariant = Object.hasOwn(variants, view.variant.value) ? view.variant.value : '';
  view.save.disabled = !recognizedVariant;
});
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => {
  if (!saving) button.closest('dialog').close();
}));
view['scan-dialog'].addEventListener('cancel', event => {
  if (saving) event.preventDefault();
});
view['scan-dialog'].addEventListener('close', () => {
  clearTimeout(nativeScanTimeout);
  photoRequest++;
  recognizedVariant = '';
  stopCamera();
  view['photo-preview'].removeAttribute('src');
});
view.camera.addEventListener('click', startCamera);
view['take-photo'].addEventListener('click', takePhoto);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && view['scan-dialog'].open && (cameraStream || view.camera.disabled && !pendingSave && view['photo-preview'].hidden)) pauseCamera();
});

view['scan-form'].addEventListener('submit', async event => {
  event.preventDefault();
  if (saving || !user || !recognizedVariant) return;
  pendingSave ??= { id: crypto.randomUUID(), variant: recognizedVariant };
  saving = true;
  view.save.disabled = true;
  view.save.textContent = 'Salvando…';
  view.camera.disabled = true;
  view.variant.disabled = true;
  view['scan-manual'].disabled = true;
  message(view['save-error'], '');
  try {
    await store.save(pendingSave.id, pendingSave.variant);
    if (!user) return;
    view['scan-dialog'].close();
    view.month.value = monthKey();
    refreshDashboard();
    notify('1 lata salva no placar.');
  } catch (error) {
    if (sessionRevoked(error)) return;
    message(view['save-error'], 'Não consegui confirmar o registro. Tente salvar novamente para concluir o mesmo registro.');
    view.save.textContent = 'Tentar salvar novamente';
  } finally {
    saving = false;
    view.save.disabled = false;
    view['scan-manual'].disabled = false;
  }
});

view['login-form'].addEventListener('submit', async event => {
  event.preventDefault();
  if (!store || view['login-submit'].disabled) return;
  view['login-submit'].disabled = true;
  message(view['login-error'], '');
  try {
    const profile = await store.signIn(view.email.value.trim(), view.password.value);
    view['login-form'].reset();
    view['login-dialog'].close();
    startLoading();
    try {
      await setSession(profile);
    } finally {
      await revealScreen();
    }
  } catch (error) {
    message(view['login-error'], error instanceof Error ? error.message : 'Não foi possível entrar. Tente novamente.');
  } finally {
    view['login-submit'].disabled = false;
  }
});

try {
  store = demo ? demoStore() : await cloudStore(config);
  await setSession(await store.user());
  store.onSignOut?.(() => {
    if (user) setSession(null);
  });
} catch {
  view.locked.hidden = false;
  view.locked.querySelector('p').textContent = 'Não foi possível conectar ao serviço de login. Reabra a página para tentar novamente.';
  view['start-login'].hidden = true;
} finally {
  await revealScreen();
}
