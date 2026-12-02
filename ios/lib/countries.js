'use strict';

const names = new Intl.DisplayNames(['en'], { type: 'region' });
const common = { hk: 'Hong Kong', tw: 'Taiwan', gb: 'United Kingdom', us: 'United States', kr: 'South Korea', ru: 'Russia' };

function countryInfo(value) {
  let code = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (code === 'uk') code = 'gb';
  if (!/^[a-z]{2}$/.test(code)) return { code: 'xx', name: 'Unknown country', flag: '🌐' };
  const name = common[code] || names.of(code.toUpperCase());
  if (!name || name === code.toUpperCase() || name === 'Unknown Region') return { code: 'xx', name: 'Unknown country', flag: '🌐' };
  const flag = Array.from(code.toUpperCase(), character => String.fromCodePoint(0x1f1e6 + character.charCodeAt(0) - 65)).join('');
  return { code, name, flag };
}

module.exports = { countryInfo };
