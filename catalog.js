// Portfólio de Monster Energy, Monster Ultra e Juice Monster listado no site brasileiro.
export const variants = {
  original: 'Monster Energy Original',
  'energy-269ml': 'Monster Energy Original 269 ml',
  'zero-sugar': 'Monster Energy Zero Sugar',
  'absolutely-zero': 'Monster Energy Absolutely Zero',
  'ultra-white': 'Ultra White (Zero Ultra)',
  'ultra-violet': 'Ultra Violet',
  'ultra-watermelon': 'Ultra Watermelon',
  'ultra-peachy-keen': 'Ultra Peachy Keen',
  'ultra-fiesta-mango': 'Ultra Fiesta Mango',
  'ultra-strawberry-dreams': 'Ultra Strawberry Dreams',
  'mango-loco': 'Juice Mango Loco',
  pipeline: 'Juice Pipeline Punch',
  pacific: 'Juice Pacific Punch',
  'rio-punch': 'Juice Rio Punch',
  khaotic: 'Juice Khaotic',
};

const aliases = {
  original: ['original green', 'monster energy original'],
  'energy-269ml': ['269 ml', '269ml'],
  'zero-sugar': ['monster energy zero sugar', 'zero sugar'],
  'absolutely-zero': ['absolutely zero'],
  'ultra-white': ['zero ultra', 'ultra white'],
  'ultra-violet': ['ultra violet'],
  'ultra-watermelon': ['ultra watermelon'],
  'ultra-peachy-keen': ['peachy keen'],
  'ultra-fiesta-mango': ['fiesta mango', 'ultra fiesta'],
  'ultra-strawberry-dreams': ['strawberry dreams'],
  'mango-loco': ['mango loco'],
  pipeline: ['pipeline punch', 'pipe line punch', 'pipeline', 'pipel ine', 'pipe line', 'pip eline'],
  pacific: ['pacific punch'],
  'rio-punch': ['rio punch'],
  khaotic: ['khaotic'],
};

export function suggestFromText(text) {
  const normalized = ` ${text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const found = Object.keys(aliases).filter(id => aliases[id].some(label => normalized.includes(` ${label} `)));
  const specific = found.filter(id => id !== 'zero-sugar' && id !== 'original' && id !== 'energy-269ml');
  if (specific.length) return specific.length === 1 ? specific[0] : '';
  if (normalized.includes(' ultra ') && normalized.includes(' strawberry ')) return 'ultra-strawberry-dreams';
  if (found.includes('energy-269ml') && !found.includes('zero-sugar')) {
    return normalized.includes(' monster ') ? 'energy-269ml' : '';
  }
  return found.length === 1 && (found[0] === 'original' || normalized.includes(' monster ')) ? found[0] : '';
}
