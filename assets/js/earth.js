(() => {
  'use strict';

  const journey = document.querySelector('.earth-journey');
  if (!journey) return;

  const points = [...journey.querySelectorAll('.earth-stage button')].map(button => {
    const topic = button.getAttribute('aria-controls').split('-')[1];
    return {
      button, topic,
      research: journey.querySelector('#note-' + topic),
      vision: journey.querySelector('#link-' + topic),
      layer: journey.querySelector('#' + topic)
    };
  });
  const modes = journey.querySelectorAll('.earth-modes button');
  const [previous, playback, next] = journey.querySelectorAll('.earth-controls button');
  const playButtons = [playback, journey.querySelector('.vision-playback')];
  const links = journey.querySelectorAll('[data-link]');
  let current = points[0];
  let pinned = null;

  function render(selected) {
    const vision = journey.dataset.mode === 'vision';
    const related = new Set();
    links.forEach(link => {
      const ends = link.dataset.link.split(' ');
      const linked = ends.includes(selected?.topic);
      if (linked) ends.forEach(end => related.add(end));
      link.classList.toggle('faded', vision && selected !== null && !linked);
    });

    for (const point of points) {
      const { button, topic, research, layer } = point;
      button.setAttribute('aria-controls', point[journey.dataset.mode].id);
      button.setAttribute('aria-pressed', String(point === (vision ? pinned : current)));
      button.classList.toggle('related', vision && related.has(topic) && point !== selected);
      layer.classList.toggle('lit', !vision && point === current);
      research.hidden = point !== current;
      point.vision.hidden = point !== selected;
    }
    journey.querySelector('#link-overview').hidden = selected !== null;
  }

  function showMode(mode) {
    journey.dataset.mode = mode;
    const vision = mode === 'vision';
    modes.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === mode)));
    journey.querySelectorAll('.earth-notes, .earth-controls').forEach(el => { el.hidden = vision; });
    journey.querySelectorAll('.connection-notes, .connection-key').forEach(el => { el.hidden = !vision; });
    pinned = null;
    render(vision ? null : current);
  }

  function step(direction) {
    current = points[(points.indexOf(current) + direction + points.length) % points.length];
    render(current);
  }

  points.forEach(point => {
    const { button } = point;
    function preview(target) {
      if (journey.dataset.mode === 'vision') render(target);
    }
    button.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') preview(point);
    });
    button.addEventListener('pointerleave', () => preview(pinned));
    button.addEventListener('focus', () => preview(point));
    button.addEventListener('blur', () => preview(pinned));
    button.addEventListener('click', () => {
      stopTour();
      if (journey.dataset.mode === 'vision') {
        pinned = pinned === point ? null : point;
        render(pinned);
      } else {
        current = point;
        render(current);
      }
    });
  });

  const layout = journey.querySelector('.earth-layout');
  const notes = journey.querySelectorAll('.earth-notes, .connection-notes');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let autoplay = !reducedMotion.matches;
  let visible = false;
  let hovering = false;

  function syncPlayback() {
    const running = autoplay && visible && !document.hidden && !hovering;
    if (autoplay || journey.hasAttribute('data-tour')) {
      journey.dataset.tour = running ? 'playing' : 'paused';
    }
    notes.forEach(panel => panel.setAttribute('aria-live', autoplay ? 'off' : 'polite'));
    playButtons.forEach(button => {
      button.setAttribute('aria-label', autoplay ? 'Pause research journey' : 'Play research journey');
      button.querySelector('i').className = autoplay ? 'bi bi-pause-fill' : 'bi bi-play-fill';
    });
  }

  function stopTour() {
    autoplay = false;
    delete journey.dataset.tour;
    syncPlayback();
  }

  function startJourney() {
    current = points[0];
    autoplay = true;
    hovering = false;
    showMode('research');
    syncPlayback();
    // Clicking the journey tab during chapter one should restart its ring too.
    const ring = current.button.getAnimations({ subtree: true })
      .find(animation => animation.animationName === 'journey-progress');
    if (ring) ring.currentTime = 0;
  }

  // The ring and the vision progress bar double as pausable timers.
  journey.addEventListener('animationend', event => {
    if (!autoplay) return;
    if (event.animationName === 'vision-progress' && journey.dataset.mode === 'vision') {
      startJourney();
    } else if (event.animationName === 'journey-progress' && current.button.contains(event.target)) {
      if (current === points.at(-1)) showMode('vision');
      else step(1);
    }
  });

  playButtons.forEach(button => button.addEventListener('click', () => {
    autoplay = !autoplay;
    hovering = false;
    syncPlayback();
  }));
  journey.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') {
      hovering = true;
      syncPlayback();
    }
  });
  journey.addEventListener('pointerleave', () => {
    hovering = false;
    syncPlayback();
  });
  journey.addEventListener('focusin', event => {
    if (!playButtons.includes(event.target) && event.target.matches(':focus-visible')) stopTour();
  });
  document.addEventListener('visibilitychange', syncPlayback);
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) stopTour();
  });
  new IntersectionObserver(([entry]) => {
    visible = entry.intersectionRatio >= .55;
    syncPlayback();
  }, { threshold: .55 }).observe(layout);

  modes.forEach(button => button.addEventListener('click', () => {
    if (button.dataset.mode === 'research') startJourney();
    else {
      stopTour();
      showMode('vision');
    }
  }));
  previous.addEventListener('click', () => { stopTour(); step(-1); });
  next.addEventListener('click', () => { stopTour(); step(1); });
  showMode('research');
  journey.classList.add('ready');
  syncPlayback();
})();
