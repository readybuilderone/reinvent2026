// Adapter over the YouTube IFrame Player API. State: loading -> ready | blocked | error.
// The transcript never depends on it: when the API or the iframe cannot load, time() stays null.

const API_URL = 'https://www.youtube.com/iframe_api';
const API_TIMEOUT = 12000;
const READY_TIMEOUT = 15000;
let apiPromise = null;

function loadApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
    const s = document.createElement('script');
    s.src = API_URL;
    s.async = true;
    s.onerror = () => reject(new Error('blocked'));
    document.head.append(s);
    setTimeout(() => reject(new Error('timeout')), API_TIMEOUT);
  }).catch((e) => { apiPromise = null; throw e; });
  return apiPromise;
}

export function createPlayer(el, { video, start = 0, autoplay = false, onState }) {
  let yt = null;
  let instance = null;
  let pending = null;
  let dead = false;
  let readyTimer = null;
  const set = (state, detail) => { if (!dead) onState(state, detail); };

  function seek(t) {
    if (!yt) { pending = t; return; }
    yt.seekTo(t, true);
    yt.playVideo();
  }

  loadApi().then((YT) => {
    if (dead) return;
    readyTimer = setTimeout(() => { if (!yt) set('blocked'); }, READY_TIMEOUT);
    instance = new YT.Player(el, {
      // youtube-nocookie.com cannot see the viewer's youtube.com sign-in, which YouTube's bot check asks for.
      host: 'https://www.youtube.com',
      videoId: video,
      width: '100%',
      height: '100%',
      playerVars: { start: Math.floor(start), autoplay: autoplay ? 1 : 0, rel: 0, playsinline: 1, origin: location.origin },
      events: {
        onReady: (e) => {
          clearTimeout(readyTimer);
          if (dead) return;
          yt = e.target;
          set('ready');
          if (pending != null) seek(pending);
        },
        onError: (e) => set('error', e.data),
      },
    });
  }, () => set('blocked'));

  return {
    seek,
    time: () => (yt ? yt.getCurrentTime() : null),
    destroy() { dead = true; clearTimeout(readyTimer); try { instance?.destroy(); } catch { /* iframe already gone */ } },
  };
}
