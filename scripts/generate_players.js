'use strict';
const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'public', 'players');
fs.mkdirSync(OUT_DIR, { recursive: true });

// Distinct, respectful stylized broadcast portrait profiles for all 22 squad players
const PLAYERS = [
  // India
  { name: 'R. Sharma', team: 'IND', num: '45', role: 'bat', skin: '#c98a5b', shade: '#a76b41', hair: '#1c1816', hairStyle: 'full', beard: 'full', brow: '#1a1512' },
  { name: 'S. Gill', team: 'IND', num: '77', role: 'bat', skin: '#d89c6f', shade: '#b77d52', hair: '#181513', hairStyle: 'swoop', beard: 'stubble', brow: '#1a1613' },
  { name: 'V. Kohli', team: 'IND', num: '18', role: 'bat', skin: '#c8875a', shade: '#a6683f', hair: '#171412', hairStyle: 'fade', beard: 'sharp', brow: '#161310' },
  { name: 'S. Iyer', team: 'IND', num: '96', role: 'bat', skin: '#c28154', shade: '#9e6239', hair: '#161311', hairStyle: 'quiff', beard: 'trim', brow: '#151210' },
  { name: 'R. Pant', team: 'IND', num: '17', role: 'wk', skin: '#d39567', shade: '#b1744a', hair: '#1c1714', hairStyle: 'short', beard: 'light', brow: '#191411' },
  { name: 'H. Pandya', team: 'IND', num: '33', role: 'ar', skin: '#b37449', shade: '#915731', hair: '#1a1613', hairStyle: 'spike', beard: 'chin', brow: '#191512' },
  { name: 'R. Jadeja', team: 'IND', num: '8', role: 'ar', skin: '#bf8053', shade: '#9c623a', hair: '#161210', hairStyle: 'styled', beard: 'royal', brow: '#15110f' },
  { name: 'K. Yadav', team: 'IND', num: '23', role: 'bowl', skin: '#cc8f61', shade: '#a86e44', hair: '#1b1613', hairStyle: 'side', beard: 'light', brow: '#181411' },
  { name: 'J. Bumrah', team: 'IND', num: '93', role: 'bowl', skin: '#bf8356', shade: '#9d643d', hair: '#191512', hairStyle: 'buzz', beard: 'trim', brow: '#171310' },
  { name: 'M. Siraj', team: 'IND', num: '73', role: 'bowl', skin: '#b87a4e', shade: '#945b35', hair: '#151210', hairStyle: 'curl', beard: 'full', brow: '#14110f' },
  { name: 'A. Patel', team: 'IND', num: '20', role: 'ar', skin: '#c48658', shade: '#a1673e', hair: '#181412', hairStyle: 'short', beard: 'sharp', brow: '#171311' },

  // Australia
  { name: 'T. Head', team: 'AUS', num: '62', role: 'bat', skin: '#e8c1a0', shade: '#c99f7c', hair: '#6b492b', hairStyle: 'side', beard: 'stache', brow: '#5c3d22' },
  { name: 'T. Short', team: 'AUS', num: '5', role: 'bat', skin: '#e5bea0', shade: '#c79c7c', hair: '#735334', hairStyle: 'short', beard: 'stubble', brow: '#63452a' },
  { name: 'S. Smith', team: 'AUS', num: '49', role: 'bat', skin: '#eac4a5', shade: '#cca281', hair: '#805c38', hairStyle: 'swoop', beard: 'clean', brow: '#6e4e2f' },
  { name: 'G. Maxwell', team: 'AUS', num: '32', role: 'ar', skin: '#e4bc9b', shade: '#c49977', hair: '#573d26', hairStyle: 'short', beard: 'full', brow: '#4d3520' },
  { name: 'M. Marsh', team: 'AUS', num: '8', role: 'ar', skin: '#e6c0a1', shade: '#c89d7c', hair: '#5c4028', hairStyle: 'fade', beard: 'trim', brow: '#4e3521' },
  { name: 'A. Turner', team: 'AUS', num: '70', role: 'bat', skin: '#e9c5a7', shade: '#cba383', hair: '#7d5b3b', hairStyle: 'quiff', beard: 'clean', brow: '#6b4c30' },
  { name: 'M. Stoinis', team: 'AUS', num: '17', role: 'ar', skin: '#dfB38e', shade: '#be916c', hair: '#2e221b', hairStyle: 'styled', beard: 'sharp', brow: '#2a1f18' },
  { name: 'P. Cummins', team: 'AUS', num: '30', role: 'bowl', skin: '#eac5a7', shade: '#cba281', hair: '#3d2c20', hairStyle: 'classic', beard: 'stubble', brow: '#332419' },
  { name: 'A. Zampa', team: 'AUS', num: '88', role: 'bowl', skin: '#e8c1a1', shade: '#c79e7c', hair: '#7c5733', hairStyle: 'long', beard: 'stubble', brow: '#69492a' },
  { name: 'J. Hazlewood', team: 'AUS', num: '38', role: 'bowl', skin: '#ecc8ac', shade: '#cca486', hair: '#694d32', hairStyle: 'classic', beard: 'clean', brow: '#594029' },
  { name: 'M. Starc', team: 'AUS', num: '56', role: 'bowl', skin: '#eac4a6', shade: '#caa080', hair: '#5d442b', hairStyle: 'swoop', beard: 'light', brow: '#4f3923' },
];

function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function hairPath(style, color) {
  switch (style) {
    case 'full':
      return `<path d="M27 36 C26 20, 35 13, 50 13 C65 13, 74 21, 73 37 C70 28, 63 23, 50 23 C37 23, 30 28, 27 36Z" fill="${color}"/>`;
    case 'swoop':
      return `<path d="M27 35 C26 19, 36 12, 52 13 C66 13, 74 22, 73 36 C68 25, 58 21, 46 23 C36 25, 31 28, 27 35Z" fill="${color}"/><path d="M35 16 C45 10, 62 12, 69 20 C59 17, 46 17, 35 20Z" fill="${color}"/>`;
    case 'fade':
      return `<path d="M29 34 C29 21, 37 14, 50 14 C63 14, 71 21, 71 34 C68 27, 61 23, 50 23 C39 23, 32 27, 29 34Z" fill="${color}"/><rect x="36" y="13" width="28" height="10" rx="5" fill="${color}"/>`;
    case 'quiff':
      return `<path d="M28 36 C27 20, 37 11, 51 11 C65 11, 73 20, 72 36 C69 26, 61 22, 50 22 C39 22, 31 26, 28 36Z" fill="${color}"/><path d="M36 15 C42 7, 59 8, 65 16 C56 13, 44 13, 36 15Z" fill="${color}"/>`;
    case 'spike':
      return `<path d="M28 34 L31 19 L39 14 L46 10 L52 14 L59 9 L66 16 L71 22 L72 34 C68 26, 60 22, 50 22 C40 22, 32 26, 28 34Z" fill="${color}"/>`;
    case 'styled':
      return `<path d="M27 36 C27 18, 36 12, 51 12 C65 12, 74 20, 73 36 C69 25, 62 21, 50 22 C38 22, 31 26, 27 36Z" fill="${color}"/><path d="M33 17 Q50 8 68 18" stroke="${color}" stroke-width="5" stroke-linecap="round" fill="none"/>`;
    case 'curl':
      return `<path d="M27 36 C26 22, 32 14, 42 13 C46 11, 54 11, 58 13 C68 14, 74 22, 73 36 C69 26, 61 23, 50 23 C39 23, 31 26, 27 36Z" fill="${color}"/>
        <circle cx="36" cy="18" r="5" fill="${color}"/><circle cx="46" cy="15" r="5.5" fill="${color}"/><circle cx="57" cy="15" r="5.5" fill="${color}"/><circle cx="65" cy="19" r="4.5" fill="${color}"/>`;
    case 'buzz':
      return `<path d="M29 34 C29 21, 38 15, 50 15 C62 15, 71 21, 71 34 C67 27, 60 23, 50 23 C40 23, 33 27, 29 34Z" fill="${color}" opacity="0.95"/>`;
    case 'long':
      return `<path d="M24 52 C22 30, 30 13, 50 13 C70 13, 78 30, 76 52 L71 50 C72 34, 65 23, 50 23 C35 23, 28 34, 29 50Z" fill="${color}"/>
        <rect x="27" y="25" width="46" height="4" rx="2" fill="#22c55e" opacity="0.9"/>`;
    case 'classic':
      return `<path d="M28 35 C27 20, 37 13, 50 13 C63 13, 73 20, 72 35 C69 26, 62 22, 50 22 C38 22, 31 26, 28 35Z" fill="${color}"/>`;
    case 'side':
      return `<path d="M27 36 C27 19, 36 13, 50 13 C65 13, 74 20, 73 36 C68 24, 59 21, 47 22 C37 23, 31 28, 27 36Z" fill="${color}"/><path d="M29 22 C41 18, 56 18, 70 23" stroke="rgba(255,255,255,0.12)" stroke-width="1.5" fill="none"/>`;
    default:
      return `<path d="M28 35 C28 20, 37 14, 50 14 C63 14, 72 20, 72 35 C69 26, 62 22, 50 22 C38 22, 31 26, 28 35Z" fill="${color}"/>`;
  }
}

function beardPath(style, color) {
  switch (style) {
    case 'full':
      return `<path d="M31 46 C31 58, 39 67, 50 67 C61 67, 69 58, 69 46 C66 53, 62 57, 57 58 C54 55, 46 55, 43 58 C38 57, 34 53, 31 46Z" fill="${color}" opacity="0.92"/>
        <path d="M41 53 Q50 50 59 53 Q55 56 50 55 Q45 56 41 53Z" fill="${color}"/>`;
    case 'sharp':
      return `<path d="M31 48 C33 59, 41 66, 50 66 C59 66, 67 59, 69 48 C65 55, 61 59, 56 59 L50 58 L44 59 C39 59, 35 55, 31 48Z" fill="${color}" opacity="0.9"/>
        <path d="M42 53 Q50 51 58 53" stroke="${color}" stroke-width="2.6" stroke-linecap="round" fill="none"/>`;
    case 'royal':
      return `<path d="M31 47 C32 60, 40 69, 50 69 C60 69, 68 60, 69 47 C65 55, 61 58, 56 59 L50 58 L44 59 C39 58, 35 55, 31 47Z" fill="${color}" opacity="0.94"/>
        <path d="M39 52 Q45 50 50 52 Q55 50 61 52 Q63 54 60 55 Q55 53 50 54 Q45 53 40 55 Q37 54 39 52Z" fill="${color}"/>`;
    case 'trim':
      return `<path d="M32 50 C34 59, 41 65, 50 65 C59 65, 66 59, 68 50 C64 56, 59 60, 50 60 C41 60, 36 56, 32 50Z" fill="${color}" opacity="0.78"/>
        <path d="M43 53 Q50 51 57 53" stroke="${color}" stroke-width="2" stroke-linecap="round" fill="none" opacity="0.85"/>`;
    case 'light':
      return `<path d="M33 52 C35 60, 42 64, 50 64 C58 64, 65 60, 67 52 C63 57, 58 60, 50 60 C42 60, 37 57, 33 52Z" fill="${color}" opacity="0.5"/>`;
    case 'chin':
      return `<path d="M40 58 Q50 66 60 58 Q56 64 50 65 Q44 64 40 58Z" fill="${color}" opacity="0.85"/>
        <path d="M44 53 Q50 51 56 53" stroke="${color}" stroke-width="2" stroke-linecap="round" fill="none"/>`;
    case 'stubble':
      return `<path d="M32 50 C34 59, 41 64, 50 64 C59 64, 66 59, 68 50 C64 56, 58 59, 50 59 C42 59, 36 56, 32 50Z" fill="${color}" opacity="0.28"/>`;
    case 'stache':
      return `<path d="M39 53 Q45 49 50 52 Q55 49 61 53 Q63 56 58 56 Q54 53 50 54 Q46 53 42 56 Q37 56 39 53Z" fill="${color}"/>`;
    default:
      return '';
  }
}

function makeAvatar(p) {
  const isInd = p.team === 'IND';
  const jerseyTop = isInd ? '#1d4ed8' : '#facc15';
  const jerseyBot = isInd ? '#0c4a6e' : '#ca8a04';
  const trim = isInd ? '#fb923c' : '#15803d';
  const bgTop = isInd ? '#111827' : '#1a170a';
  const bgBot = '#050507';
  const rim = isInd ? '#38bdf8' : '#fbbf24';
  const numColor = isInd ? 'rgba(255,255,255,0.92)' : '#142b16';
  const id = slug(p.name);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="${p.name}">
  <defs>
    <linearGradient id="bg-${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${bgTop}"/>
      <stop offset="100%" stop-color="${bgBot}"/>
    </linearGradient>
    <radialGradient id="rim-${id}" cx="0.5" cy="0.32" r="0.62">
      <stop offset="0%" stop-color="${rim}" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="${rim}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="j-${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${jerseyTop}"/>
      <stop offset="100%" stop-color="${jerseyBot}"/>
    </linearGradient>
    <clipPath id="c-${id}"><circle cx="50" cy="50" r="48"/></clipPath>
  </defs>
  <g clip-path="url(#c-${id})">
    <rect width="100" height="100" fill="url(#bg-${id})"/>
    <circle cx="50" cy="36" r="44" fill="url(#rim-${id})"/>
    <!-- subtle floodlight arc -->
    <path d="M12 18 Q50 2 88 18" stroke="${rim}" stroke-width="1" opacity="0.25" fill="none"/>
    <!-- jersey & shoulders -->
    <path d="M10 100 C12 77, 25 69, 41 67 L50 74 L59 67 C75 69, 88 77, 90 100 Z" fill="url(#j-${id})"/>
    <!-- collar & shoulder trim -->
    <path d="M40 67 L50 78 L60 67" fill="none" stroke="${trim}" stroke-width="3.2" stroke-linejoin="round"/>
    <path d="M22 76 L34 69" stroke="${trim}" stroke-width="2.5" stroke-linecap="round" opacity="0.85"/>
    <path d="M78 76 L66 69" stroke="${trim}" stroke-width="2.5" stroke-linecap="round" opacity="0.85"/>
    <!-- subtle jersey stripe / number -->
    <text x="50" y="92" text-anchor="middle" font-family="Barlow Condensed, Arial Narrow, sans-serif" font-weight="700" font-size="13" fill="${numColor}" letter-spacing="0.06em">${p.num}</text>
    <!-- neck -->
    <rect x="42" y="57" width="16" height="16" rx="6" fill="${p.shade}"/>
    <path d="M42 63 Q50 69 58 63" fill="${p.shade}" opacity="0.85"/>
    <!-- ears -->
    <ellipse cx="29" cy="43" rx="4.2" ry="6.2" fill="${p.shade}"/>
    <ellipse cx="71" cy="43" rx="4.2" ry="6.2" fill="${p.shade}"/>
    <!-- head -->
    <ellipse cx="50" cy="42" rx="20.5" ry="23.5" fill="${p.skin}"/>
    <!-- subtle facial shading -->
    <path d="M31 46 C33 59, 41 65, 50 65 C59 65, 67 59, 69 46 C66 56, 58 61, 50 61 C42 61, 34 56, 31 46Z" fill="${p.shade}" opacity="0.22"/>
    <!-- hair -->
    ${hairPath(p.hairStyle, p.hair)}
    <!-- eyebrows -->
    <path d="M37 37 Q42 35 46 37" stroke="${p.brow}" stroke-width="2.2" stroke-linecap="round" fill="none"/>
    <path d="M54 37 Q58 35 63 37" stroke="${p.brow}" stroke-width="2.2" stroke-linecap="round" fill="none"/>
    <!-- eyes -->
    <ellipse cx="42" cy="42" rx="2.6" ry="2.2" fill="#181515"/>
    <ellipse cx="58" cy="42" rx="2.6" ry="2.2" fill="#181515"/>
    <circle cx="42.9" cy="41.2" r="0.8" fill="#ffffff"/>
    <circle cx="58.9" cy="41.2" r="0.8" fill="#ffffff"/>
    <!-- nose -->
    <path d="M50 43 L48.8 49.2 Q50 50.2 51.8 49" stroke="${p.shade}" stroke-width="1.6" stroke-linecap="round" fill="none"/>
    <!-- beard/mustache -->
    ${beardPath(p.beard, p.hair)}
    <!-- smile / mouth -->
    <path d="M45 56 Q50 58.6 55 56" stroke="#7c3d32" stroke-width="1.7" stroke-linecap="round" fill="none"/>
  </g>
  <circle cx="50" cy="50" r="48" fill="none" stroke="${rim}" stroke-width="2.5" opacity="0.72"/>
</svg>
`;
}

for (const p of PLAYERS) {
  const file = path.join(OUT_DIR, `${slug(p.name)}.svg`);
  fs.writeFileSync(file, makeAvatar(p));
}
console.log(`Generated ${PLAYERS.length} player SVG portraits in ${OUT_DIR}`);
