// EXAMPLE app: line icons, 24 × 24, drawn with the current text colour.
import type { Entity } from './devices';

const PATHS = {
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  fan: 'M12 12c0-4 1-8 4-8s2 5-4 8zm0 0c4 0 8 1 8 4s-5 2-8-4zm0 0c0 4-1 8-4 8s-2-5 4-8zm0 0c-4 0-8-1-8-4s5-2 8 4z',
  blinds: 'M4 4h16M5 4v16M19 4v16M5 8h14M5 12h14M5 16h14',
  garage: 'M3 10l9-6 9 6v10H3zM7 20v-7h10v7M7 16h10',
  thermometer: 'M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0zM12 9v7',
  speaker: 'M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM12 7h.01M12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 15v2',
  unlocked: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2M12 15v2',
  shield: 'M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6z',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5h3v14H8zM13 5h3v14h-3z',
  gauge: 'M4 16a8 8 0 1 1 16 0M12 16l4-5M12 16h.01',
  door: 'M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17M4 21h16M14 12h.01',
  motion: 'M13 4a1.5 1.5 0 1 0 0 .01M10 21l2-6 3 3v3M8 12l3-4 4 1 2 3M11 8l-1 5',
  drop: 'M12 3c3 4 6 7.5 6 11a6 6 0 0 1-12 0c0-3.5 3-7 6-11z',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  button: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  dot: 'M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

/** The icon for an entity, by its domain and device class. */
export function iconOf(entity: Entity): IconName {
  const deviceClass = entity.attributes.device_class;
  switch (entity.domain) {
    case 'light':
      return 'bulb';
    case 'switch':
    case 'input_boolean':
      return 'plug';
    case 'fan':
      return 'fan';
    case 'cover':
      return deviceClass === 'garage' || deviceClass === 'gate' ? 'garage' : deviceClass === 'door' ? 'door' : 'blinds';
    case 'climate':
    case 'water_heater':
      return 'thermometer';
    case 'media_player':
      return 'speaker';
    case 'lock':
      return entity.state === 'locked' ? 'lock' : 'unlocked';
    case 'alarm_control_panel':
      return 'shield';
    case 'scene':
      return 'sparkle';
    case 'script':
      return 'play';
    case 'button':
    case 'input_button':
      return 'button';
    case 'binary_sensor':
      if (deviceClass === 'door' || deviceClass === 'window' || deviceClass === 'opening' || deviceClass === 'garage_door') return 'door';
      if (deviceClass === 'motion' || deviceClass === 'occupancy' || deviceClass === 'presence') return 'motion';
      if (deviceClass === 'moisture') return 'drop';
      return 'dot';
    case 'sensor':
      if (deviceClass === 'temperature') return 'thermometer';
      if (deviceClass === 'humidity' || deviceClass === 'moisture') return 'drop';
      return 'gauge';
    case 'person':
    case 'device_tracker':
      return 'person';
    default:
      return 'dot';
  }
}
