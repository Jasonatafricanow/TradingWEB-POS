import React, { memo, useMemo } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { Product } from '@/api';
import { Monogram, Tag } from '@/components/ui';
import { formatPosMoney } from '@/i18n';
import type { Translator } from '@/i18n/core/catalog';
import type { Locale } from '@/i18n/core/locale';
import { colors, font, nums, radius, shadow } from '@/theme';
import type { Currency } from '@/utils/money';

interface ProductGridItemProps {
  product: Product;
  columns: number;
  locale: Locale;
  currency: Currency;
  t: Translator;
  onPress: (product: Product) => void;
}

export const ProductGridItem = memo(function ProductGridItem({
  product,
  columns,
  locale,
  currency,
  t,
  onPress,
}: ProductGridItemProps) {
  const stock = useMemo(() => (
    product.hasVariants
      ? product.variants.reduce((sum, variant) => sum + (variant.stock ?? 0), 0)
      : product.stock
  ), [product]);

  const soldOut = stock !== null && stock <= 0;
  return (
    <Pressable
      onPress={() => onPress(product)}
      accessibilityRole="button"
      accessibilityLabel={product.name}
      style={({ pressed }) => ({
        flex: 1 / columns,
        margin: 5,
        backgroundColor: colors.card,
        borderRadius: radius.md,
        padding: 12,
        borderWidth: 1,
        borderColor: pressed ? colors.primary : colors.border,
        minHeight: 112,
        opacity: soldOut ? 0.6 : 1,
        transform: [{ scale: pressed ? 0.97 : 1 }],
        ...shadow.card,
      })}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <Monogram name={product.name} size={34} />
        {product.hasVariants && <Tag text={t('catalog.variant_count', { count: product.variants.length })} tone="default" />}
      </View>
      <View style={{ marginTop: 8 }}>
        <Text numberOfLines={2} style={{ fontSize: font.sm, fontWeight: '600', color: colors.text, lineHeight: 18 }}>
          {product.name}
        </Text>
        <Text style={[nums, { fontSize: font.md, fontWeight: '800', color: colors.text, marginTop: 4 }]}>
          {product.priceCents !== null
            ? formatPosMoney(locale, product.priceCents, currency)
            : product.hasVariants
              ? t('catalog.multi_variant')
              : t('catalog.unpriced')}
        </Text>
        {stock !== null && stock <= 5 && (
          <View style={{ marginTop: 6 }}>
            <Tag
              text={soldOut ? t('catalog.out_of_stock') : t('catalog.stock_remaining', { count: stock })}
              tone={soldOut ? 'danger' : 'warn'}
            />
          </View>
        )}
      </View>
    </Pressable>
  );
});
