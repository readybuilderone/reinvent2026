const KEY = 'reinvent2026:v1';

// Status is one enum per session, so "want" and "watched" can never both be set.
// Each button toggles its own state off, and otherwise moves the session into it.
const NEXT = {
  want: { none: 'want', want: 'none', watched: 'want' },
  watched: { none: 'watched', want: 'watched', watched: 'none' },
};

export const STATUS = {
  want: { label: '想看', done: '已加入想看' },
  watched: { label: '已看', done: '已看完' },
};

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    if (v && typeof v === 'object') return { progress: v.progress ?? {}, profile: v.profile ?? null, talkMode: v.talkMode ?? null, talkLayout: v.talkLayout ?? null, positions: v.positions ?? {} };
  } catch { /* corrupt or blocked storage falls back to empty state */ }
  return { progress: {}, profile: null, talkMode: null, talkLayout: null, positions: {} };
}

const state = load();
const listeners = new Set();

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* private mode: keep in memory */ }
}

export const store = {
  status: (id) => state.progress[id] ?? 'none',
  act(id, action) {
    const next = NEXT[action][store.status(id)];
    if (next === 'none') delete state.progress[id];
    else state.progress[id] = next;
    save();
    listeners.forEach((fn) => fn({ kind: 'progress', id }));
  },
  entries: () => Object.entries(state.progress),
  clearProgress() {
    state.progress = {};
    save();
    listeners.forEach((fn) => fn({ kind: 'progress' }));
  },
  get profile() { return state.profile; },
  setProfile(p) {
    state.profile = p;
    save();
    listeners.forEach((fn) => fn({ kind: 'profile' }));
  },
  get talkMode() { return state.talkMode; },
  setTalkMode(m) {
    state.talkMode = m;
    save();
  },
  get talkLayout() { return state.talkLayout; },
  setTalkLayout(l) {
    state.talkLayout = l;
    save();
  },
  position: (video) => state.positions[video] ?? null,
  setPosition(video, t) {
    if (t == null) delete state.positions[video];
    else state.positions[video] = Math.floor(t);
    save();
  },
  subscribe: (fn) => listeners.add(fn),
};
