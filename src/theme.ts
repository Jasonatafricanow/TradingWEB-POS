// 视觉令牌：「收银纸 + 墨色」——暖白底、墨黑主操作、青绿强调，金额一律等宽数字。
// 保留原有 key（primary / primarySoft / dark …），所有页面无需改动即可继承新配色。

/** 基础色板；语义色（下方 colors）引用这里，换肤只改这一处 */
const palette = {
  stone500: '#6E6C66',
};

export const colors = {
  bg: '#F4F2ED',
  card: '#FFFFFF',
  cardAlt: '#FAF9F6',
  text: '#16181D',
  sub: palette.stone500,
  faint: '#A3A099',
  border: '#E6E2DA',
  primary: '#0F766E',
  primarySoft: '#E2F1EE',
  success: '#15803D',
  successSoft: '#E6F4EA',
  danger: '#C2410C',
  dangerSoft: '#FCEDE4',
  warn: '#B45309',
  warnSoft: '#FBF0DC',
  dark: '#16181D',
  darkSoft: '#2A2D34',
  onDark: '#F4F2ED',
  onDarkSub: '#A7A59F',
};

export const radius = { sm: 10, md: 14, lg: 22, pill: 999 };

export const font = { xs: 11, sm: 13, md: 15, lg: 17, xl: 22, xxl: 30, hero: 40 };

/** 金额 / 数量统一用等宽数字，列对齐更像收银小票 */
export const nums = { fontVariant: ['tabular-nums'] as ('tabular-nums')[] };

export const shadow = {
  card: {
    shadowColor: '#16181D',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  float: {
    shadowColor: '#16181D',
    shadowOpacity: 0.22,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
};

/** 无商品图时的色块：按名称稳定取色，便于收银员凭颜色记位置 */
const SWATCHES: [string, string][] = [
  ['#E2F1EE', '#0F766E'],
  ['#FBF0DC', '#B45309'],
  ['#EDE9FE', '#6D28D9'],
  ['#FCE7EF', '#BE185D'],
  ['#E0EDFB', '#1D4ED8'],
  ['#ECEFE3', '#4D7C0F'],
];

export function swatchFor(name: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const [bg, fg] = SWATCHES[h % SWATCHES.length];
  return { bg, fg };
}
