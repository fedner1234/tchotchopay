import React, { useState, useRef } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Image,
  FlatList, Dimensions, Animated,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from '../theme/colors';

const { width } = Dimensions.get('window');

const SLIDES = [
  {
    id: '1',
    emoji: '💸',
    title: 'Send Money to Haiti',
    subtitle: 'Transfer USD instantly to any MonCash or NatCash wallet. Under 3% fee — always.',
  },
  {
    id: '2',
    emoji: '🏦',
    title: 'Save in US Dollars',
    subtitle: 'Keep your money safe in a USD wallet. Never lose value to HTG inflation again.',
  },
  {
    id: '3',
    emoji: '💳',
    title: 'Spend with Your Card',
    subtitle: 'Get a Visa Debit card — virtual now, physical soon. Use it anywhere in the world.',
  },
  {
    id: '4',
    emoji: '🛒',
    title: 'Haitian Marketplace',
    subtitle: 'Pay for electricity, phone top-ups, school fees, and local merchants — all in one app.',
  },
];

export default function OnboardingScreen({ navigation }) {
  const [current, setCurrent] = useState(0);
  const flatRef = useRef(null);

  const next = () => {
    if (current < SLIDES.length - 1) {
      flatRef.current?.scrollToIndex({ index: current + 1 });
      setCurrent(current + 1);
    } else {
      navigation.replace('Login');
    }
  };

  const skip = () => navigation.replace('Login');

  return (
    <SafeAreaView style={styles.safe}>
      {/* Logo header */}
      <View style={styles.logoHeader}>
        <Image source={require('../../assets/tp-logo.jpg')} style={styles.headerLogo} resizeMode="contain" />
      </View>

      {/* Skip */}
      <TouchableOpacity style={styles.skipBtn} onPress={skip}>
        <Text style={styles.skipText}>Skip</Text>
      </TouchableOpacity>

      {/* Slides */}
      <FlatList
        ref={flatRef}
        data={SLIDES}
        horizontal pagingEnabled
        showsHorizontalScrollIndicator={false}
        keyExtractor={(item) => item.id}
        onMomentumScrollEnd={(e) => {
          const idx = Math.round(e.nativeEvent.contentOffset.x / width);
          setCurrent(idx);
        }}
        renderItem={({ item }) => (
          <View style={styles.slide}>
            <View style={styles.emojiCircle}>
              <Text style={styles.slideEmoji}>{item.emoji}</Text>
            </View>
            <Text style={styles.slideTitle}>{item.title}</Text>
            <Text style={styles.slideSub}>{item.subtitle}</Text>
          </View>
        )}
      />

      {/* Dots */}
      <View style={styles.dots}>
        {SLIDES.map((_, i) => (
          <View key={i} style={[styles.dot, i === current && styles.dotActive]} />
        ))}
      </View>

      {/* CTA */}
      <View style={styles.bottom}>
        <TouchableOpacity style={styles.btnPrimary} onPress={next}>
          <Text style={styles.btnPrimaryText}>
            {current < SLIDES.length - 1 ? 'Next →' : 'Get Started'}
          </Text>
        </TouchableOpacity>
        {current === SLIDES.length - 1 && (
          <TouchableOpacity style={styles.btnSecondary} onPress={() => navigation.replace('Login')}>
            <Text style={styles.btnSecondaryText}>I already have an account</Text>
          </TouchableOpacity>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.cream },

  logoHeader: { alignItems: 'center', paddingTop: 12, paddingBottom: 4 },
  headerLogo: { width: 140, height: 90, borderRadius: 10, backgroundColor: COLORS.white },

  skipBtn: { alignSelf: 'flex-end', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 4 },
  skipText: { fontSize: 14, color: COLORS.textMid, fontWeight: '600' },

  slide: {
    width,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 36,
    paddingTop: 32,
    paddingBottom: 20,
  },
  emojiCircle: {
    width: 120, height: 120, borderRadius: 60,
    backgroundColor: COLORS.white,
    borderWidth: 2, borderColor: COLORS.border,
    alignItems: 'center', justifyContent: 'center',
    marginBottom: 36,
    shadowColor: COLORS.navy, shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08, shadowRadius: 20, elevation: 4,
  },
  slideEmoji: { fontSize: 52 },
  slideTitle: {
    fontSize: 26, fontWeight: '800', color: COLORS.navy,
    textAlign: 'center', marginBottom: 14, lineHeight: 32,
  },
  slideSub: {
    fontSize: 15, color: COLORS.textMid, textAlign: 'center',
    lineHeight: 22,
  },

  dots: { flexDirection: 'row', justifyContent: 'center', gap: 8, marginBottom: 32 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.border },
  dotActive: { width: 24, backgroundColor: COLORS.gold },

  bottom: { paddingHorizontal: 24, paddingBottom: 24, gap: 12 },
  btnPrimary: {
    backgroundColor: COLORS.gold, borderRadius: 14,
    paddingVertical: 16, alignItems: 'center',
    shadowColor: COLORS.gold, shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.3, shadowRadius: 12, elevation: 4,
  },
  btnPrimaryText: { color: COLORS.navy, fontSize: 16, fontWeight: '800' },
  btnSecondary: {
    backgroundColor: COLORS.white, borderRadius: 14,
    paddingVertical: 14, alignItems: 'center',
    borderWidth: 1.5, borderColor: COLORS.navy,
  },
  btnSecondaryText: { color: COLORS.navy, fontSize: 15, fontWeight: '700' },
});
