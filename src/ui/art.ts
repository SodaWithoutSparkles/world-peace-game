import type { RpsMove } from '../game/types.ts';
import { P1_COLOR, P2_COLOR, renderObjectSvg } from '../svg/sprites.ts';

const icons = {
  menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M5 5l14 14M5 19L19 5',
  back: 'M20 12H4m7-7-7 7 7 7',
  plus: 'M4 12h16M12 4v16',
  join: 'M13 4h7v16h-7M3 12h12m-5-5 5 5-5 5',
  leave: 'M11 4H4v16h7m-2-8h12m-5-5 5 5-5 5',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 2.8q-1 .4-1 2.2m0 3h.01',
  history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7m8-10v5l4 2',
  link: 'M9 15l6-6M7 11l-2 2a4.3 4.3 0 0 0 6 6l2-2m-2-10 2-2a4.3 4.3 0 0 1 6 6l-2 2',
  check: 'M3 12l6 6L21 5',
  debug: 'M8 7l-5 5 5 5m8-10 5 5-5 5m-2-14-4 18',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
  upgrade: 'M4 18l8-7 8 7M4 11l8-7 8 7',
  attack: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v6m0 10v6M1 12h6m10 0h6M12 12h.01',
  place: 'M4 16 16 4q1-1 3 1t1 3L8 20l-6 2zM14 6l4 4M4 16l4 4',
  language: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
};

export function icon(name: keyof typeof icons): string {
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`;
}

// Pen drawings for the three throws. A single outline keeps them clear at thumb size.
const hands = {
  rock: 'M14 50C9 45 6 38 6 29L7 20Q8 12 16 15Q19 6 27 11Q33 6 39 13Q49 10 50 21L51 35Q50 46 43 51L42 55L16 56ZM16 15L15 28Q15 34 23 32M27 11L26 27M39 13L39 27Q42 33 50 29M7 30Q11 24 20 26L33 29Q37 36 29 38L20 37L25 44M12 40L14 44M15 42L17 45',
  paper: 'M17 53C12 48 5 34 4 29Q5 23 10 27L17 35L13 12Q14 6 20 9L25 27L25 7Q27 1 32 5L34 26L38 9Q43 4 46 11L43 29L49 17Q54 13 56 19L51 40Q50 48 43 53L42 56L18 56ZM17 35Q26 35 29 45M26 33Q37 28 44 33M44 41L42 45M47 40L45 44',
  scissors: 'M19 55L17 50C11 46 8 38 10 31Q12 26 18 28L13 10Q14 3 20 7L29 25L37 6Q42 1 45 8L39 28Q46 23 48 31Q55 30 54 38Q53 47 44 51L43 55ZM18 28L32 32Q37 36 30 40L22 39Q28 42 28 47M39 28L35 37Q34 43 41 42L48 31M41 42Q46 48 51 40M15 36L17 39M14 39L16 42',
};

export function hand(move: RpsMove): string {
  return `<svg class="hand" aria-hidden="true" viewBox="0 0 60 60" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="${hands[move]}"/></svg>`;
}

export function lobbyScene(): string {
  const castle = (color: string, seed: number) =>
    renderObjectSvg('castle', { color, seed, variantOrLevel: 2, width: 184, height: 184 });
  const cannon = renderObjectSvg('gun', { color: P1_COLOR, seed: 25, width: 122, height: 105 });
  const wall = renderObjectSvg('wall', { color: P2_COLOR, seed: 8, variantOrLevel: 2, width: 122, height: 105 });
  return `<svg class="scene" viewBox="0 0 660 187" aria-hidden="true">
    <g transform="translate(5 -6)">${castle(P1_COLOR, 14)}</g>
    <g transform="translate(655 -6) scale(-1 1)">${castle(P2_COLOR, 78)}</g>
    <g transform="translate(170 85)">${cannon}</g>
    <g transform="translate(383 90)">${wall}</g>
    <g fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path stroke="${P1_COLOR}" stroke-dasharray="7 9" d="M294 89Q367 -8 432 75"/>
      <path stroke="${P1_COLOR}" d="M424 72l12 8-1-14M180 31l7-12m2 18 12-8M57 169l90-2"/>
      <path stroke="${P2_COLOR}" d="M484 41l-14-10m23 4-4-14m18 149 88-3"/>
      <path stroke="#a37a28" d="M331 97l4 10 10 3-10 4-3 11-5-11-10-3 10-4zM234 30l3 7 8 2-8 4-2 7-3-7-7-3 7-3zM609 14l2 6 6 2-6 3-2 6-3-6-6-2 6-3z"/>
    </g>
  </svg>`;
}

