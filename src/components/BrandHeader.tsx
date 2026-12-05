import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Image, Text, View } from 'react-native';
import { getBrand } from '@/config/branding';
import { useI18n } from '@/i18n';
import { colors, font } from '@/theme';

/** 登录页顶部品牌区：名称 / 标语 / Logo 全部来自 getBrand()，可按部署替换 */
export function BrandHeader() {
  const { t } = useI18n();
  const brand = getBrand();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 22, paddingHorizontal: 4 }}>
      {brand.logo ? (
        <Image
          source={brand.logo}
          accessibilityIgnoresInvertColors
          style={{ width: 46, height: 46, borderRadius: 14 }}
          resizeMode="contain"
        />
      ) : (
        <View style={{ width: 46, height: 46, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="receipt-outline" size={24} color="#fff" />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: font.xl, fontWeight: '800', color: colors.text, letterSpacing: -0.3 }}>
          {brand.name}
        </Text>
        <Text style={{ color: colors.sub, marginTop: 2, fontSize: font.sm }}>
          {brand.tagline ?? t('auth.subtitle')}
        </Text>
      </View>
    </View>
  );
}
