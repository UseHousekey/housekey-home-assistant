// EXAMPLE app: a slide-to-confirm control for actions that let someone in. A tap does nothing; the
// knob has to be dragged (nearly) to the end, or moved there with the arrow keys.

export interface Slide {
  el: HTMLElement;
  setLabel(text: string): void;
  setDisabled(disabled: boolean): void;
}

const KEY_STEP = 25;
const CONFIRM_AT = 0.92;

export function slideToConfirm(label: string, onConfirm: () => Promise<void>): Slide {
  const track = document.createElement('div');
  track.className = 'slide';
  const text = document.createElement('span');
  text.className = 'slide-label';
  text.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('span');
  fill.className = 'slide-fill';
  const knob = document.createElement('button');
  knob.type = 'button';
  knob.className = 'slide-knob';
  knob.setAttribute('role', 'slider');
  knob.setAttribute('aria-valuemin', '0');
  knob.setAttribute('aria-valuemax', '100');
  knob.append(arrow());
  track.append(fill, text, knob);

  let busy = false;
  let fraction = 0;
  let drag: { pointer: number; startX: number; startFraction: number } | null = null;

  const room = () => Math.max(1, track.clientWidth - knob.offsetWidth - 8);
  const show = (value: number, animate: boolean) => {
    fraction = Math.min(1, Math.max(0, value));
    track.classList.toggle('animate', animate);
    knob.style.transform = `translateX(${fraction * room()}px)`;
    fill.style.width = `calc(${fraction * room()}px + ${knob.offsetWidth / 2 + 4}px)`;
    text.style.opacity = String(1 - fraction * 1.4);
    knob.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
  };

  const finish = async () => {
    if (fraction < CONFIRM_AT || busy) {
      show(0, true);
      return;
    }
    busy = true;
    show(1, true);
    track.classList.add('busy');
    try {
      await onConfirm();
    } finally {
      busy = false;
      track.classList.remove('busy');
      show(0, true);
    }
  };

  knob.addEventListener('pointerdown', (event) => {
    if (busy || knob.disabled) return;
    knob.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, startX: event.clientX, startFraction: fraction };
  });
  knob.addEventListener('pointermove', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    show(drag.startFraction + (event.clientX - drag.startX) / room(), false);
  });
  const release = (event: PointerEvent) => {
    if (drag?.pointer !== event.pointerId) return;
    drag = null;
    void finish();
  };
  knob.addEventListener('pointerup', release);
  knob.addEventListener('pointercancel', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    drag = null;
    show(0, true);
  });
  knob.addEventListener('keydown', (event) => {
    if (busy) return;
    const step = { ArrowRight: KEY_STEP, ArrowUp: KEY_STEP, ArrowLeft: -KEY_STEP, ArrowDown: -KEY_STEP, Home: -100 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    show(fraction + step / 100, true);
    if (fraction >= 1) void finish();
  });
  knob.addEventListener('blur', () => {
    if (!busy) show(0, true);
  });

  const setLabel = (value: string) => {
    text.textContent = value;
    knob.setAttribute('aria-label', value);
  };
  setLabel(label);
  requestAnimationFrame(() => show(0, false));

  return {
    el: track,
    setLabel,
    setDisabled(disabled) {
      knob.disabled = disabled;
      track.classList.toggle('disabled', disabled);
    },
  };
}

function arrow(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M5 12h13M13 6l6 6-6 6');
  svg.append(path);
  return svg;
}
