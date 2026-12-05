import type { ImageSourcePropType } from 'react-native';

/**
 * 品牌标识配置：登录页顶部的名称 / 标语 / Logo 都从这里读，界面里不写死。
 *
 * 替换方式（优先级从高到低）：
 * 1. 运行时：调用 setBrand({ name, logo, ... })（例如从服务器 bootstrap 下发后写入）。
 * 2. 构建时环境变量：EXPO_PUBLIC_POS_BRAND_NAME / EXPO_PUBLIC_POS_BRAND_TAGLINE /
 *    EXPO_PUBLIC_POS_BRAND_LOGO_URL（https 图片地址）。
 * 3. 改本文件 DEFAULT_BRAND，例如 logo: require('../../assets/brand-logo.png')。
 *
 * 未配置 logo 时显示默认图标；未配置 tagline 时用 i18n 的 auth.subtitle。
 */
export interface BrandConfig {
  /** 显示名称，如 "TradingWEB POS" */
  name: string;
  /** 名称下方的一行标语；不填则使用多语言默认文案 */
  tagline?: string;
  /** Logo：本地 require(...) 或 { uri: 'https://...' } */
  logo?: ImageSourcePropType;
}

export const DEFAULT_BRAND: BrandConfig = {
  name: 'TradingWEB POS',
};

function envBrand(): Partial<BrandConfig> {
  const b: Partial<BrandConfig> = {};
  const name = process.env.EXPO_PUBLIC_POS_BRAND_NAME?.trim();
  const tagline = process.env.EXPO_PUBLIC_POS_BRAND_TAGLINE?.trim();
  const logoUrl = process.env.EXPO_PUBLIC_POS_BRAND_LOGO_URL?.trim();
  if (name) b.name = name;
  if (tagline) b.tagline = tagline;
  if (logoUrl && /^https:\/\/\S+$/i.test(logoUrl)) b.logo = { uri: logoUrl };
  return b;
}

let runtimeBrand: Partial<BrandConfig> = {};

export function setBrand(patch: Partial<BrandConfig>): void {
  runtimeBrand = { ...runtimeBrand, ...patch };
}

export function getBrand(): BrandConfig {
  return { ...DEFAULT_BRAND, ...envBrand(), ...runtimeBrand };
}
