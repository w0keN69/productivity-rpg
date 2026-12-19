// In Track app shell: owns the store, the UI state, rendering, saving and
// event dispatch. Screens and sheets live in their own modules and plug in
// through the registries below.
//
// ===========================================================================
// CONTRACT FOR SCREEN AND SHEET MODULES (read this before adding a feature)
// ===========================================================================
//
// RENDERING
//   Every change re-renders the whole app into #app from:
//     store.get()  -> {data, completed}   saved user data (core/store.js)
//     ui           -> {tab, sheet, sheetData, filter, collapsed, shopTab, profilePage}   in-memory, never saved
//     authSession  -> Supabase session, or null when signed out
//   Render functions are pure: ctx in, HTML string out. No DOM access, no
//   state changes. Pass every user or cloud string through esc() from
//   ./helpers.js. Icons come from icon(name, size) in ./icons.js.
//
//   ctx = {s, ui, auth, saveStatus}
//     s           store.get()  (s.data = profile, routines, xp, coins, …; s.completed)
//     ui          the ui object below (read it, don't change it while rendering)
//     auth        authSession (null when signed out)
//     saveStatus  'Saved' | 'Saving…' | 'Synced' | 'Offline'. To show it, render
//                 <span id="saveStatus">${esc(ctx.saveStatus)}</span>; save()
//                 then updates that element's text without a re-render.
//
// SCREENS  ui/screens/<name>.js, one per bottom tab
//   export function render(ctx) { return '<header class="header">…</header>…'; }
//   Registered in `screens` under the tab name (Today, Progress, Quests, Shop, Profile).
//
// SHEETS  ui/sheets/<file>.js, bottom sheets opened with openSheet(name, data)
//   export function <sheetName>(ctx) { return '<h2 class="sheet-title">…</h2>…'; }
//   Return the sheet's content only: app.js adds the backdrop, panel, grab
//   handle and close button, and labels the dialog with the first heading.
//   ctx.ui.sheetData is the `data` given to openSheet. Registered in `sheets`;
//   names in FULL_HEIGHT_SHEETS open at full height.
//
// ACTIONS
//   Any screen or sheet module may export
//     export const actions = { name(el, event, api) { … } };
//   app.js merges all of them into one registry (a duplicate name logs a
//   warning; the later module wins). Markup triggers an action by name:
//     <button type="button" data-action="name" data-id="…">   on click
//     <select data-action="name"> / <input data-action="name">  on change
//     <input data-action="name" data-on="input">                on every keystroke
//     <form data-action="name">                                 on submit (default prevented)
//   `el` is the element carrying data-action: read el.dataset.*, el.value,
//   or new FormData(el) for forms. Clicks inside a nested data-action element
//   run only the innermost one.
//
//   api = {store, ui, render, save, toast, openSheet, closeSheet,
//          getAuth, setAuth, isEditing}
//     store       core store: mutate store.get().data in place, or store.set / store.replace
//     ui          UI state object; change it, then call render()
//     render()    re-render everything (keeps the open sheet's scroll and the focused field)
//     save()      debounced local save + cloud content sync when signed in
//     toast(msg)  short status message at the top of the screen
//     openSheet(name, data?) / closeSheet()
//     getAuth()   current Supabase session or null; setAuth(session) replaces it (no render)
//     isEditing() true while a text field / select has focus. Timers must not
//                 call render() then: update text nodes only.
//   Typical action: change data -> api.save() -> api.render() -> api.toast('…').
//   Async actions are fine. An uncaught error or rejection is logged and toasted.
//   Never import app.js from a screen or sheet module: use ctx and api.
//
//   Built-in actions: setTab (data-tab="Today"), openSheet (data-sheet="name"),
//   closeSheet.
// ===========================================================================

import {createStore} from '../core/store.js';
import {loadState, saveState, persistStorage, enqueueSync, clearSyncQueue} from '../services/storage.js';
import {refreshDailyState} from '../services/game.js';
import {getSession, isCloudConfigured, onAuthStateChange} from '../services/auth.js';
import {loadCloudState, syncLocalContent} from '../services/cloudSync.js';
import {esc, ALL_FILTER} from './helpers.js';
import {icon} from './icons.js';
import {applyTheme, getTheme} from './theme.js';

import * as todayScreen from './screens/today.js';
import * as progressScreen from './screens/progress.js';
import * as questsScreen from './screens/quests.js';
import * as shopScreen from './screens/shop.js';
import * as profileScreen from './screens/profile.js';
import * as habitSheets from './sheets/habit.js';
import * as focusSheets from './sheets/focus.js';
import * as notesSheets from './sheets/notes.js';
import * as runnerSheets from './sheets/runner.js';
import * as creatorSheets from './sheets/creator.js';
import {mountScenes} from './runner/scene.js';
import {setCharacter, setPreview} from './runner/sprites.js';
import {loadParts} from './runner/avatar.js';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export const store = createStore();

/** In-memory UI state. Never saved; a reload starts on Today with no sheet open. */
export const ui = {
  tab: 'Today',          // key of `screens`
  sheet: null,           // key of `sheets`, or null when no sheet is open
  sheetData: null,       // data passed to openSheet(name, data)
  filter: ALL_FILTER,    // Today routine chip filter: a routine name, or ALL_FILTER ('') for all
  collapsed: new Set(),  // routine names whose group is collapsed on Today
  shopTab: 'Locker',     // Shop segment: 'Locker' (runner looks) or 'Rewards'
  profilePage: ''        // Profile settings sub-page ('theme', 'cloud', 'migration', 'backup'), '' = main page
};

let authSession = null;
let saveStatus = 'Saved';
let saveTimer = null;
let toastTimer = null;
let renderedSheet = null; // sheet name currently in the DOM, to animate only on first open
let sheetOpener = null;   // how to find the button that opened the sheet, to give focus back on close

const appRoot = document.getElementById('app');

// ---------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------

/**
 * Bottom tabs, in order. Today sits in the middle as a raised home button
 * (Tiaan's choice, 2026-12-18). Profile shows the player's initial instead of an icon.
 */
const TABS = [
  {name: 'Progress', icon: 'progress'},
  {name: 'Quests', icon: 'quests'},
  {name: 'Today', icon: 'home', home: true},
  {name: 'Shop', icon: 'shop'},
  {name: 'Profile', icon: 'user'}
];

const screens = {
  Today: todayScreen.render,
  Progress: progressScreen.render,
  Quests: questsScreen.render,
  Shop: shopScreen.render,
  Profile: profileScreen.render
};

const sheets = {
  addHabit: habitSheets.addHabit,
  editHabit: habitSheets.editHabit,
  routine: habitSheets.routine,
  focus: focusSheets.focus,
  notes: notesSheets.notes,
  race: runnerSheets.race,
  train: runnerSheets.train,
  creator: creatorSheets.creator
};

/** Sheets that open at (almost) full screen height instead of fitting their content. */
const FULL_HEIGHT_SHEETS = new Set(['focus', 'notes', 'creator']);

const coreActions = {
  setTab(el) {
    const tab = el.dataset.tab;
    if (!screens[tab]) return;
    if (tab === ui.tab) {
      // Tapping Profile again on a settings sub-page goes back to the main Profile page.
      if (tab === 'Profile' && ui.profilePage) {
        ui.profilePage = '';
        render();
        window.scrollTo(0, 0);
        return;
      }
      // Tapping the current tab again scrolls back to the top.
      window.scrollTo({top: 0, behavior: 'smooth'});
      return;
    }
    ui.tab = tab;
    ui.profilePage = ''; // coming back to Profile later starts on its main page
    render();
    window.scrollTo(0, 0);
  },
  openSheet(el) {
    openSheet(el.dataset.sheet);
  },
  closeSheet() {
    closeSheet();
  }
};

/** Merge action objects; a repeated name is reported because the later one silently replaces the first. */
function mergeActions(...sources) {
  const merged = {};
  for (const source of sources) {
    for (const [name, handler] of Object.entries(source || {})) {
      if (merged[name]) console.warn('Duplicate action "' + name + '": the later definition wins.');
      merged[name] = handler;
    }
  }
  return merged;
}

const actions = mergeActions(
  coreActions,
  todayScreen.actions, progressScreen.actions, questsScreen.actions, shopScreen.actions, profileScreen.actions,
  habitSheets.actions, focusSheets.actions, notesSheets.actions, runnerSheets.actions,
  creatorSheets.actions
);

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export function render() {
  if (ui.sheet && !sheets[ui.sheet]) {
    console.warn('Unknown sheet:', ui.sheet);
    ui.sheet = null;
    ui.sheetData = null;
  }
  if (!screens[ui.tab]) ui.tab = 'Today';

  const ctx = {s: store.get(), ui, auth: authSession, saveStatus};
  // The runner drawn everywhere is the saved character; the creator shows its draft instead.
  setCharacter(ctx.s.data.runner?.avatar || null);
  if (ui.sheet !== 'creator') setPreview(null);
  const kept = captureView();
  // Animate only when a sheet appears where none was open; re-renders and
  // switching from one sheet to another keep the panel still.
  const opening = !!ui.sheet && !renderedSheet;
  const sameSheet = !!ui.sheet && ui.sheet === renderedSheet;

  appRoot.innerHTML = `
    <div class="shell"${ui.sheet ? ' inert' : ''}>
      <main class="screen" data-screen="${ui.tab}">${screens[ui.tab](ctx)}</main>
      ${ui.tab === 'Today' ? fab() : ''}
      ${tabBar(ctx.s.data)}
    </div>
    ${ui.sheet ? sheetLayer(ui.sheet, sheets[ui.sheet](ctx), opening) : ''}`;

  renderedSheet = ui.sheet;
  document.body.classList.toggle('sheet-open', !!ui.sheet);
  labelSheet();
  restoreView(kept, {opening, sameSheet});
  mountScenes(); // start / keep the runner animation on any stadium canvas now on the page
}

function fab() {
  return `
    <button type="button" class="fab" data-action="openAdd" aria-label="Add a habit">
      ${icon('plus', 28)}
    </button>`;
}

function tabBar(data) {
  const items = TABS.map(tab => {
    const active = tab.name === ui.tab;
    const glyph = tab.name === 'Profile' ? avatar(data.profile?.name) : icon(tab.icon, tab.home ? 26 : 24);
    const badge = tab.name === 'Shop' ? `<span class="badge coin">${esc(data.coins ?? 0)}</span>` : '';
    return `
      <button type="button" class="tab${tab.home ? ' home' : ''}${active ? ' active' : ''}" data-action="setTab" data-tab="${tab.name}"${active ? ' aria-current="page"' : ''}>
        <span class="tab-glyph">${glyph}${badge}</span>
        <span class="tab-label">${tab.name}</span>
      </button>`;
  }).join('');
  return `<nav class="tabbar" aria-label="Sections"><div class="tabbar-inner">${items}</div></nav>`;
}

/** First letter of the player's name in a circle, or a person icon before a name is set. */
function avatar(name) {
  const initial = Array.from(String(name || '').trim())[0];
  return initial ? `<span class="tab-avatar">${esc(initial.toUpperCase())}</span>` : icon('user', 24);
}

function sheetLayer(name, content, opening) {
  const full = FULL_HEIGHT_SHEETS.has(name);
  return `
    <div class="sheet-layer${opening ? ' entering' : ''}">
      <div class="sheet-backdrop" data-action="closeSheet"></div>
      <section class="sheet${full ? ' full' : ''}" role="dialog" aria-modal="true" tabindex="-1" data-sheet="${name}">
        <div class="sheet-grab" aria-hidden="true"></div>
        <button type="button" class="sheet-close" data-action="closeSheet" aria-label="Close">${icon('close', 20)}</button>
        <div class="sheet-body">${content}</div>
      </section>
    </div>`;
}

/** Name the open dialog after its first heading, so screen readers announce it. */
function labelSheet() {
  const sheet = appRoot.querySelector('.sheet');
  const heading = sheet && sheet.querySelector('h1, h2, h3');
  if (!heading) return;
  heading.id = heading.id || 'sheet-heading';
  sheet.setAttribute('aria-labelledby', heading.id);
}

/** Remember what a full re-render would otherwise lose: the focused field (by id) and the sheet's scroll. */
function captureView() {
  const active = document.activeElement;
  const focused = active && active !== document.body && appRoot.contains(active) ? active : null;
  const sheetBody = appRoot.querySelector('.sheet-body');
  return {
    focusId: focused ? focused.id : '',
    focusInSheet: !!(focused && focused.closest('.sheet')),
    selection: focused && typeof focused.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd]
      : null,
    sheetScroll: sheetBody ? sheetBody.scrollTop : 0
  };
}

function restoreView(kept, {opening, sameSheet}) {
  if (sameSheet) {
    const sheetBody = appRoot.querySelector('.sheet-body');
    if (sheetBody) sheetBody.scrollTop = kept.sheetScroll;
  }
  const field = kept.focusId ? document.getElementById(kept.focusId) : null;
  if (field && appRoot.contains(field) && !field.closest('[inert]')) {
    field.focus({preventScroll: true});
    if (kept.selection && field.setSelectionRange) {
      try { field.setSelectionRange(kept.selection[0], kept.selection[1]); } catch { /* type without a caret */ }
    }
  } else if (ui.sheet && (opening || kept.focusInSheet)) {
    // Keep keyboard focus inside the open sheet instead of dropping it on <body>.
    appRoot.querySelector('.sheet')?.focus({preventScroll: true});
  }
}

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------

export function openSheet(name, data = null) {
  if (!sheets[name]) {
    console.warn('Unknown sheet:', name);
    return;
  }
  if (!ui.sheet) sheetOpener = describeOpener(document.activeElement);
  ui.sheet = name;
  ui.sheetData = data;
  render();
}

/**
 * Remember the button that opened a sheet by its data-* attributes (the
 * element itself is replaced on every render), so closeSheet() can put
 * keyboard focus back on it instead of losing it at the top of the page.
 */
function describeOpener(el) {
  if (!el || !el.dataset || !el.dataset.action || !appRoot.contains(el)) return null;
  if (el.id) return '#' + CSS.escape(el.id);
  // The first class tells apart buttons with the same action (the + button vs. a routine's "Add").
  const kind = el.classList[0] ? '.' + CSS.escape(el.classList[0]) : '';
  const keys = ['action', 'id', 'sheet', 'routine'].filter(key => el.dataset[key] !== undefined);
  return kind + keys.map(key => `[data-${key}="${CSS.escape(el.dataset[key])}"]`).join('');
}

function restoreOpenerFocus() {
  const selector = sheetOpener;
  sheetOpener = null;
  if (!selector) return;
  const el = appRoot.querySelector(selector);
  if (el && !el.closest('[inert]')) el.focus({preventScroll: true});
}

export function closeSheet() {
  if (!ui.sheet) return;
  const layer = appRoot.querySelector('.sheet-layer');
  ui.sheet = null;
  ui.sheetData = null;
  render();
  if (layer) playLeaving(layer);
  restoreOpenerFocus();
}

/**
 * Slide the removed sheet out. render() has already taken it out of #app, so
 * the old node is put back just before #app as an inert copy that removes
 * itself; later re-renders cannot interrupt it.
 */
function playLeaving(layer) {
  layer.classList.remove('entering');
  layer.classList.add('leaving');
  layer.setAttribute('inert', '');
  layer.setAttribute('aria-hidden', 'true');
  appRoot.before(layer);
  const remove = () => layer.remove();
  layer.addEventListener('animationend', event => {
    if (event.target.classList.contains('sheet')) remove();
  });
  setTimeout(remove, 400); // in case animations are disabled or never fire
}

// ---------------------------------------------------------------------------
// Feedback and saving
// ---------------------------------------------------------------------------

export function toast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  // Longer messages (like "Cloud is asleep…") stay up longer so they can be read: 2.8s to 8s.
  const duration = Math.min(8000, Math.max(2800, String(message).length * 55));
  toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

function setSaveStatus(text) {
  saveStatus = text;
  const el = document.getElementById('saveStatus');
  if (el) el.textContent = text;
  // Today's small "Offline" pill (signed-in only) follows the status without a re-render.
  document.querySelectorAll('[data-offline-pill]').forEach(pill => { pill.hidden = text !== 'Offline'; });
}

/**
 * Debounced save: local storage first, then (when signed in) the cloud
 * content sync. A failed cloud sync is queued for later and shown as Offline.
 */
export function save() {
  clearTimeout(saveTimer);
  setSaveStatus('Saving…');
  saveTimer = setTimeout(writeSave, 150);
}

/** The save itself, run by the debounce timer or straight away by flushSave(). */
async function writeSave() {
  saveTimer = null;
  const snapshot = store.get();
  await saveState(snapshot.data, snapshot.completed);
  if (!authSession) {
    setSaveStatus('Saved');
    return;
  }
  try {
    await syncLocalContent(authSession, snapshot.data);
    await clearSyncQueue();
    setSaveStatus('Synced');
  } catch (error) {
    console.error('Cloud content sync failed', error);
    await enqueueSync({type: 'content', version: snapshot.data.version});
    setSaveStatus('Offline');
  }
}

/**
 * Save now if a save is still waiting on the debounce timer. Called when the
 * app is hidden or closed, so a change made in the last moment before leaving
 * (a check-off, then straight to the home screen) is not lost. The local copy
 * (localStorage) is written synchronously inside saveState, before any await.
 */
function flushSave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  writeSave();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
});
window.addEventListener('pagehide', flushSave);

// ---------------------------------------------------------------------------
// Event dispatch
// ---------------------------------------------------------------------------

const FORM_FIELDS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color']);

/** True while the user is typing or choosing in a form field. */
function isEditing() {
  const el = document.activeElement;
  if (!el) return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && !NON_TEXT_INPUTS.has(el.type);
}

const api = {
  store, ui, render, save, toast, openSheet, closeSheet,
  getAuth: () => authSession,
  setAuth: session => { authSession = session; },
  isEditing
};

const GENERIC_ERROR = 'In Track encountered an error. Your saved data is unchanged.';

/**
 * Async actions still running, keyed by action name + target id (e.g.
 * "redeem:r_123"). A second tap on the same button while its request is
 * still out is ignored, so a slow cloud call can't be sent twice. Taps on
 * other buttons, and quick actions that finish at once, are never held up.
 */
const running = new Set();

function runAction(el, event) {
  const name = el.dataset.action;
  const action = actions[name];
  if (!action) {
    console.warn('No action named "' + name + '"');
    return;
  }
  const key = name + ':' + (el.dataset.id || '');
  if (running.has(key)) return;
  const fail = error => {
    console.error('Action "' + name + '" failed', error);
    toast(GENERIC_ERROR);
  };
  try {
    const result = action(el, event, api);
    if (result && typeof result.then === 'function') {
      running.add(key);
      result.catch(fail).finally(() => running.delete(key));
    }
  } catch (error) {
    fail(error);
  }
}

// Clicks: buttons, rows, chips, backdrop. Form fields and forms use change/submit instead.
document.addEventListener('click', event => {
  const el = event.target.closest('[data-action]');
  if (!el || FORM_FIELDS.has(el.tagName) || el.tagName === 'FORM') return;
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
  if (el.tagName === 'A') event.preventDefault();
  runAction(el, event);
});

document.addEventListener('change', event => {
  const el = event.target;
  if (!FORM_FIELDS.has(el.tagName) || !el.dataset.action || el.dataset.on === 'input') return;
  runAction(el, event);
});

document.addEventListener('input', event => {
  const el = event.target;
  if (!el.dataset || !el.dataset.action || el.dataset.on !== 'input') return;
  runAction(el, event);
});

document.addEventListener('submit', event => {
  const form = event.target;
  if (!form.dataset.action) return;
  event.preventDefault();
  runAction(form, event);
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && ui.sheet) closeSheet();
});

// Last-resort handlers: log, and tell the user their data is safe.
window.addEventListener('error', event => {
  console.error(event);
  toast(GENERIC_ERROR);
});
window.addEventListener('unhandledrejection', event => {
  console.error(event.reason);
});

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

// Tells the start-up intro (ui/intro.js) that local data is on screen, so it
// can stop holding its last frame and fade into the app. Cloud loading carries
// on afterwards and never delays this.
function signalReady() {
  if (window.__inTrackReady) return;
  window.__inTrackReady = true;
  try { window.dispatchEvent(new Event('intrack:ready')); } catch (e) { /* the intro also gives up waiting on its own */ }
}

async function init() {
  // Colour theme first (index.html already set it; this also syncs the browser bar colour).
  applyTheme(getTheme());
  // Load and show local data first. Cloud/CDN availability must never block the app UI.
  const saved = await loadState();
  if (saved?.data) {
    refreshDailyState(saved.data);
    const completed = saved.completed && typeof saved.completed === 'object' ? saved.completed : {};
    store.replace(saved.data, completed);
  }
  render();

  // Runner character: load its art, then redraw so the Locker and Profile show it.
  // New players (no character yet) get the character creator first.
  loadParts().then(ok => { if (ok && !isEditing()) render(); });
  if (!store.get().data.runner?.avatar && !ui.sheet) {
    openSheet('creator', creatorSheets.creatorData(store.get().data, true));
  }
  signalReady();
  // After the ready signal: some browsers keep this pending while they ask the user.
  await persistStorage();

  if (isCloudConfigured()) {
    try {
      authSession = await getSession();
      await onAuthStateChange(session => {
        // Token refreshes keep the same user: skip the re-render so open forms keep their text.
        const userChanged = (authSession?.user?.id || null) !== (session?.user?.id || null);
        authSession = session;
        if (userChanged) render();
      });
    } catch (error) {
      console.error('Cloud authentication unavailable; continuing locally.', error);
    }
  }

  if (authSession) {
    try {
      const cloud = await loadCloudState(authSession);
      const current = store.get();
      if (Object.keys(cloud.data.routines || {}).length) {
        store.set({data: {...current.data, ...cloud.data, profile: current.data.profile}, completed: cloud.completed});
        await saveState(store.get().data, store.get().completed);
      }
    } catch (error) {
      console.error('Cloud load failed', error);
      toast('Cloud data could not be loaded; local data is still available.');
    }
  }
  render();
}

shopScreen.startRewardTicker(api); // one 1s interval for reward countdowns
focusSheets.startFocusTicker(api); // one 1s interval for the focus timer (state lives in ui/focus.js)
init();
